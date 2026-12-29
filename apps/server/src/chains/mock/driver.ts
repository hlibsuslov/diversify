import { createHash, randomBytes } from "node:crypto";
import { NATIVE, type ChainKey, type MinBuy, type Token } from "@diversify/shared";
import { NoRouteError, slippageRevert } from "../evm/errors.ts";
import {
  DirectUnsupportedError,
  type ChainDriver,
  type DetectedDeposit,
  type FeeLevel,
  type SwapBuildOptions,
  type PreparedTx,
  type RiskFlag,
  type ScanResult,
  type SecretKey,
  type SignedTx,
  type SignOptions,
  type SimulationResult,
  type SwapQuote,
  type Sweep,
  type SweepItem,
  type SwapQuoteRequest,
  type TokenMeta,
  type TransferFacts,
  type TransferFee,
  type TxStatus,
} from "../types.ts";

/**
 * In-memory chain used by the "Simulator" network and the test suite. It behaves like a real chain
 * from the engine's point of view (heights, deposits, constant-product pools, signing, receipts) so
 * the whole pipeline, including the live code path, can run without touching real funds.
 * Heights are unix milliseconds, so cursors stay valid across restarts. State is not persisted.
 */
export const MOCK_TOKENS: (TokenMeta & { priceUsd: number })[] = [
  { address: "0x00000000000000000000000000000000000000a1", symbol: "mUSD", name: "Mock Dollar", decimals: 6, priceUsd: 1 },
  { address: "0x00000000000000000000000000000000000000b2", symbol: "mBTC", name: "Mock Bitcoin", decimals: 8, priceUsd: 97_000 },
  { address: "0x00000000000000000000000000000000000000c3", symbol: "mETH", name: "Mock Ether", decimals: 18, priceUsd: 3_600 },
  { address: "0x00000000000000000000000000000000000000d4", symbol: "mDOGE", name: "Mock Doge", decimals: 8, priceUsd: 0.31 },
  { address: "0x00000000000000000000000000000000000000e5", symbol: "mRUG", name: "Mock Honeypot", decimals: 18, priceUsd: 0.0001 },
];
/**
 * Test hook: more simulator tokens (a 20-token basket, a thin pool). Registered per process (each test file runs in its own),
 * read wherever MOCK_TOKENS is: the driver, the price service. `poolDepthUsd` overrides the pool depth of that token.
 */
const EXTRA_TOKENS: (TokenMeta & { priceUsd: number; poolDepthUsd?: number })[] = [];
export function registerMockToken(t: TokenMeta & { priceUsd: number; poolDepthUsd?: number }): void {
  const address = t.address.toLowerCase();
  if (!findMockToken(address)) EXTRA_TOKENS.push({ ...t, address });
}
export function findMockToken(address: string): (TokenMeta & { priceUsd: number; poolDepthUsd?: number }) | undefined {
  const a = address.toLowerCase();
  return MOCK_TOKENS.find((x) => x.address === a) ?? EXTRA_TOKENS.find((x) => x.address === a);
}
export const MOCK_NATIVE_PRICE_USD = 600;
const POOL_DEPTH_USD = 2_000_000;
const FEE_PER_TX = 21_000n * 3_000_000_000n; // 0.000063 MOCK
/** What opening an account for a recipient locks (test hook recipientSetup). */
export const MOCK_ACCOUNT_RENT = 1_000_000_000_000_000n; // 0.001 MOCK

interface MockTx {
  from: string;
  sentAt: number;
  height: bigint;
  status: "confirmed" | "failed";
  outs: { owner: string; asset: string; amount: bigint }[];
}

export class MockDriver implements ChainDriver {
  readonly chain: ChainKey = "mock";
  readonly kind = "mock" as const;
  /** Its transactions are confirmed as soon as they are sent. */
  readonly pollMs = 50;
  private balances = new Map<string, bigint>();
  private deposits: (DetectedDeposit & { to: string })[] = [];
  private txs = new Map<string, MockTx>();
  private nonces = new Map<string, number>();
  /** Signed but not (yet) broadcast: like an EVM tx whose nonce is still unused, it can still land. */
  private signedOnly = new Set<string>();
  /** How long a transaction takes to confirm once it is sent; what it moves, it moves at once (DIVERSIFY_SIMULATOR_CONFIRM_MS). */
  confirmMs = 0;
  /** Test hook: make the next broadcasts fail on-chain. */
  failNextTxs = 0;
  /** Test hook: output assets whose route can't pay a recipient other than the wallet (buildSwap then throws DirectUnsupportedError). */
  directUnsupported = new Set<string>();
  /**
   * Test hook: recipients that need an account opened before a swap can pay them (like a Solana token account). The first
   * buildSwap to one returns that preparation tx (asking for a re-quote, with its rent) ahead of the swap; once it landed the swap is plain.
   */
  recipientSetup = new Set<string>();
  private prepared = new Set<string>();
  /** Test hook: the preparation tx lands but the account still isn't usable, so every swap asks for another one. */
  setupNeverLands = false;
  /**
   * Test hook: rent the wallet locks the first time it receives a token (like a Solana token account), native base units; 0 = none.
   * accountSetupCost reports it while the wallet holds none of the token, a swap that opens the account pays it, and its simulation
   * fails without the coin for it.
   */
  accountRent = 0n;
  /** Test hook: every buildSwap call, to see who the engine asked the output to be paid to. */
  readonly swapCalls: { wallet: string; recipient: string; assetOut: string }[] = [];

  private lastHeight = 0n;
  /** Unix ms, strictly increasing whenever something is written, so each deposit gets its own height. */
  private height(): bigint {
    const now = BigInt(Date.now());
    return now > this.lastHeight ? now : this.lastHeight;
  }
  private nextHeight(): bigint {
    this.lastHeight = this.height() + 1n;
    return this.lastHeight;
  }
  async getHead(): Promise<bigint> {
    return this.height();
  }
  async getSafeHeight(): Promise<bigint> {
    return this.height();
  }

  /** Simulates an incoming transfer from an outside address. */
  injectDeposit(to: string, asset: string, amount: bigint): string {
    const txHash = `0x${randomBytes(32).toString("hex")}`;
    const height = this.nextHeight();
    this.deposits.push({
      to: to.toLowerCase(),
      txHash,
      logIndex: asset === NATIVE ? -1 : 0,
      asset,
      amount,
      from: "0x000000000000000000000000000000000000beef",
      height,
      timestamp: Date.now(),
    });
    this.credit(to, asset, amount);
    return txHash;
  }

  async scanDeposits(wallet: string, fromCursor: string | null, toHeight: bigint): Promise<ScanResult> {
    const w = wallet.toLowerCase();
    // Unlike real drivers the simulator replays from 0 on first scan: injected deposits must not be lost.
    const from = fromCursor === null ? 0n : BigInt(fromCursor);
    const deposits = this.deposits.filter((d) => d.to === w && d.height > from && d.height <= toHeight).map(({ to: _to, ...d }) => d);
    return { deposits, cursor: toHeight.toString() };
  }

  /** Test hook: how many token-paid buys of one batch may be in flight together (see ChainDriver.parallelBuys). */
  maxParallelBuys = 1;
  parallelBuys(assetIn: string): number {
    return assetIn === NATIVE ? 1 : this.maxParallelBuys;
  }

  /** Test hook: how many tokens one transaction may forward (see ChainDriver.buildSweep); 0: each on its own. */
  sweepMax = 0;
  /** Test hook: tokens that can't be sent with others, seen before the transaction is built, or only when it is simulated. */
  sendsAlone = new Set<string>();
  failsInSweep = new Set<string>();
  async buildSweep(wallet: string, to: string, items: readonly SweepItem[]): Promise<Sweep> {
    const all = await Promise.all(items.map(async (i) => (await this.getBalance(wallet, i.asset)) >= i.amount && !this.sendsAlone.has(i.asset)));
    const included = all.flatMap((ok, index) => (ok ? [index] : [])).slice(0, this.sweepMax);
    const alone = all.flatMap((ok, index) => (ok ? [] : [{ index, reason: "it goes alone" }]));
    const moves = included.map((i) => ({ asset: items[i]!.asset, amount: items[i]!.amount.toString() }));
    const tx = included.length > 0 ? { label: "transfer", payload: { type: "sweep", from: wallet, to, items: JSON.stringify(moves) } } : null;
    return { tx, included, alone, coin: FEE_PER_TX };
  }

  async getBalance(wallet: string, asset: string): Promise<bigint> {
    return this.balances.get(key(wallet, asset)) ?? 0n;
  }
  async getWalletBalances(wallet: string): Promise<Map<string, bigint>> {
    const prefix = `${wallet.toLowerCase()}:`;
    const out = new Map<string, bigint>([[NATIVE, await this.getBalance(wallet, NATIVE)]]);
    for (const [k, v] of this.balances)
      if (k.startsWith(prefix) && v !== 0n) out.set(k.slice(prefix.length), await this.getBalance(wallet, k.slice(prefix.length)));
    return out;
  }
  async getTokenMeta(asset: string): Promise<TokenMeta> {
    if (asset === NATIVE) return { address: NATIVE, symbol: "MOCK", name: "Mock coin", decimals: 18 };
    const t = findMockToken(asset);
    if (!t) throw new Error(`Unknown mock token ${asset}`);
    return { address: t.address, symbol: t.symbol, name: t.name, decimals: t.decimals };
  }

  async quote(req: SwapQuoteRequest): Promise<SwapQuote> {
    if (req.excludeVenues?.includes("mock") && this.venueDepthUsd === null) throw new NoRouteError("No route: every venue is left out of this quote");
    // The test venue: deep, but only for a buy that stays on the wallet.
    const inUsd = (Number(req.amountIn) / 10 ** this.decimalsOf(req.assetIn)) * this.priceOf(req.assetIn);
    const tooSmall = this.venueMinBuyUsd !== null && inUsd < this.venueMinBuyUsd;
    if (this.venueDepthUsd !== null && !tooSmall && req.directDelivery !== true && !req.excludeVenues?.includes("mock-venue")) {
      const viaVenue = this.amountOut(req.assetIn, req.assetOut, req.amountIn, this.venueDepthUsd);
      const pool = this.amountOut(req.assetIn, req.assetOut, req.amountIn);
      const margin = BigInt(req.venueMarginBps ?? this.venueAdvantageBps);
      if (viaVenue > pool && viaVenue * 10_000n >= pool * (10_000n + margin)) {
        const inMeta = await this.getTokenMeta(req.assetIn);
        const outMeta = await this.getTokenMeta(req.assetOut);
        return {
          dex: "mock-venue" as SwapQuote["dex"],
          venues: ["mock-venue"],
          assetIn: req.assetIn,
          assetOut: req.assetOut,
          amountIn: req.amountIn,
          expectedOut: viaVenue,
          minOut: (viaVenue * BigInt(10_000 - req.slippageBps)) / 10_000n,
          priceImpactBps: 0,
          route: `${inMeta.symbol} → ${outMeta.symbol} (mock venue)`,
          liquidityUsd: this.venueDepthUsd,
          gasEstimate: FEE_PER_TX,
          payload: { amountIn: req.amountIn.toString() },
          quotedAt: Date.now(),
        };
      }
    }
    const expectedOut = this.amountOut(req.assetIn, req.assetOut, req.amountIn);
    const spot = this.amountOut(req.assetIn, req.assetOut, req.amountIn / 1000n || 1n) * 1000n;
    const impact = spot > 0n ? Number(((spot - expectedOut) * 10_000n) / spot) : null;
    const inMeta = await this.getTokenMeta(req.assetIn);
    const outMeta = await this.getTokenMeta(req.assetOut);
    return {
      dex: "mock",
      venues: ["mock"],
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut,
      minOut: (expectedOut * BigInt(10_000 - req.slippageBps)) / 10_000n,
      priceImpactBps: impact === null ? null : Math.max(0, impact),
      route: `${inMeta.symbol} → ${outMeta.symbol} (mock pool)`,
      liquidityUsd: req.assetOut === MOCK_TOKENS[4]!.address ? 900 : this.depthOf(req.assetOut),
      gasEstimate: FEE_PER_TX,
      payload: { amountIn: req.amountIn.toString() },
      quotedAt: Date.now(),
    };
  }

  /** Test hook: the asset stock buys may be converted to first (see ChainDriver.stockHub); null (default): none. */
  stockHubAsset: string | null = null;
  stockHubAdvantageBps = 50;
  stockHub(assetIn: string): { asset: string; minAdvantageBps: number } | null {
    if (!this.stockHubAsset || assetIn.toLowerCase() === this.stockHubAsset.toLowerCase()) return null;
    return { asset: this.stockHubAsset, minAdvantageBps: this.stockHubAdvantageBps };
  }
  /** Test hook: a venue only a buy to the wallet may use, quoted as `venueDepthUsd` (see ChainDriver.directSkipsVenues). */
  venueDepthUsd: number | null = null;
  /** Test hook: how much more the venue must pay than the pool to be chosen (a request's venueMarginBps overrides it). */
  venueAdvantageBps = 0;
  directSkipsVenues(): boolean {
    return this.venueDepthUsd !== null;
  }
  /** Test hook: the smallest order the test venue takes, USD (see ChainDriver.minBuy); it applies to tokenized stocks. */
  venueMinBuyUsd: number | null = null;
  minBuy(token: Pick<Token, "stock">): MinBuy | null {
    if (this.venueDepthUsd === null || this.venueMinBuyUsd === null || !token.stock) return null;
    return { usd: this.venueMinBuyUsd, venue: "mock-venue", reason: "the test venue takes no smaller order", source: "test", measuredAt: "2026-12-22" };
  }
  /** Test hook: the depth of one pair's pool, USD, by `${assetIn}>${assetOut}` (lowercase): a venue deep for one input only. */
  readonly pairDepthUsd = new Map<string, number>();

  /** Test hook: fee multiplier, to simulate gas spikes. */
  feeMultiplier = 1n;
  /** Test hook: fee divisor, for a chain whose fees are a tiny share of a few dollars (Solana). Estimates only. */
  feeDivisor = 1n;
  async estimateSwapFee(level: FeeLevel): Promise<bigint> {
    return (FEE_PER_TX * { economy: 1n, standard: 2n, fast: 4n }[level] * this.feeMultiplier) / this.feeDivisor;
  }
  /** A swap paid with a token sends an approval first (buildSwap), and every simulated transaction costs the same. */
  async estimateApprovalFee(level: FeeLevel, count = 1): Promise<bigint> {
    return (await this.estimateSwapFee(level)) * BigInt(count);
  }
  /** Every simulated transaction costs exactly FEE_PER_TX, and simulate() wants it on top of a native amount. */
  async estimateTransferFee(_wallet: string, _asset: string, _to: string, _level: FeeLevel): Promise<TransferFee> {
    return { fee: FEE_PER_TX, maxFee: FEE_PER_TX };
  }

  async transferFacts(wallet: string, _to: string, assets: readonly string[]): Promise<TransferFacts[]> {
    return Promise.all(
      assets.map(async (asset) => ({
        asset,
        balance: await this.getBalance(wallet, asset),
        blocked: null,
        withheld: null,
        fee: FEE_PER_TX,
        maxFee: FEE_PER_TX,
        rent: 0n,
      })),
    );
  }

  /** Test hook: swaps leave the approval out while the wallet's allowance covers them, as on EVM chains; by default each sends its own. */
  sharesApprovals = false;
  readonly typicalSwapGas = 150_000n;
  /** What each wallet approved and has not spent, by wallet and token (while sharesApprovals). */
  readonly allowances = new Map<string, bigint>();
  private transferRefused(wallet: string, p: Record<string, string>): string | null {
    if (p.assetOut === MOCK_TOKENS[4]!.address) return "honeypot";
    return this.allowed(wallet, p.assetIn!) < BigInt(p.amountIn!) ? "allowance" : null;
  }
  private allowed(wallet: string, asset: string): bigint | number {
    return this.sharesApprovals && asset !== NATIVE ? (this.allowances.get(key(wallet, asset)) ?? 0n) : Number.POSITIVE_INFINITY;
  }
  private moveAllowance(wallet: string, p: Record<string, string>): void {
    if (!this.sharesApprovals) return;
    if (p.type === "approve" && p.amount) this.allowances.set(key(wallet, p.asset!), BigInt(p.amount));
    const left = p.type === "swap" ? this.allowances.get(key(wallet, p.assetIn!)) : undefined;
    if (left !== undefined) this.allowances.set(key(wallet, p.assetIn!), left - BigInt(p.amountIn!));
  }

  async buildSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: SwapBuildOptions): Promise<PreparedTx[]> {
    this.swapCalls.push({ wallet, recipient, assetOut: quote.assetOut });
    if (recipient.toLowerCase() !== wallet.toLowerCase() && this.directUnsupported.has(quote.assetOut.toLowerCase())) {
      throw new DirectUnsupportedError("the simulated route can't pay a third party");
    }
    const swap = {
      type: "swap",
      from: wallet,
      to: recipient,
      assetIn: quote.assetIn,
      assetOut: quote.assetOut,
      amountIn: quote.amountIn.toString(),
      minOut: quote.minOut.toString(),
      // A quote of the test venue fills at the venue's depth (see venueDepthUsd).
      ...(quote.dex === ("mock-venue" as SwapQuote["dex"]) && quote.liquidityUsd !== null ? { venueDepthUsd: String(quote.liquidityUsd) } : {}),
    };
    const setup: PreparedTx[] =
      this.recipientSetup.has(recipient.toLowerCase()) && !this.prepared.has(key(recipient, quote.assetOut))
        ? [
            {
              label: "create-account",
              payload: { type: "prepare", from: wallet, recipient, asset: quote.assetOut },
              requoteAfter: true,
              costs: { rentNative: MOCK_ACCOUNT_RENT.toString() },
            },
          ]
        : [];
    if (quote.assetIn === NATIVE) return [...setup, { label: "swap", payload: swap, recipient, ...(setup.length ? { dependsOnPrevious: true } : {}) }];
    const approved = this.sharesApprovals && this.allowed(wallet, quote.assetIn) >= quote.amountIn;
    if (approved) return [...setup, { label: "swap", payload: swap, recipient, ...(setup.length ? { dependsOnPrevious: true } : {}) }];
    const approve = {
      type: "approve",
      from: wallet,
      ...(this.sharesApprovals ? { asset: quote.assetIn, amount: String(opts?.allowance ?? quote.amountIn) } : {}),
    };
    return [
      ...setup,
      { label: "approve", payload: approve, ...(setup.length ? { dependsOnPrevious: true } : {}) },
      { label: "swap", payload: swap, dependsOnPrevious: true, recipient },
    ];
  }
  async accountSetupCost(wallet: string, asset: string): Promise<bigint> {
    if (this.accountRent === 0n || asset === NATIVE) return 0n;
    return (await this.getBalance(wallet, asset)) > 0n ? 0n : this.accountRent;
  }

  async buildTransfer(wallet: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]> {
    return [{ label: "transfer", payload: { type: "transfer", from: wallet, to, asset, amount: amount.toString() } }];
  }

  async simulate(tx: PreparedTx, wallet: string): Promise<SimulationResult> {
    const p = tx.payload as Record<string, string>;
    const native = await this.getBalance(wallet, NATIVE);
    if (native < FEE_PER_TX) return { ok: false, error: "insufficient funds for gas", fee: FEE_PER_TX, amountOut: null };
    if (p.type === "prepare" && native < FEE_PER_TX + MOCK_ACCOUNT_RENT)
      return { ok: false, error: "insufficient funds for rent", fee: FEE_PER_TX, amountOut: null };
    if (p.type === "swap" || p.type === "transfer") {
      const asset = p.type === "swap" ? p.assetIn! : p.asset!;
      const need = BigInt(p.type === "swap" ? p.amountIn! : p.amount!) + (asset === NATIVE ? FEE_PER_TX : 0n);
      if ((await this.getBalance(wallet, asset)) < need) return { ok: false, error: "transfer amount exceeds balance", fee: FEE_PER_TX, amountOut: null };
    }
    if (p.type === "sweep") {
      for (const [n, i] of sweepItems(p).entries())
        if (this.failsInSweep.has(i.asset) || (await this.getBalance(wallet, i.asset)) < i.amount)
          return { ok: false, error: "transfer refused", fee: FEE_PER_TX, amountOut: null, failedItem: n };
    }
    if (p.type === "swap" && (await this.accountSetupCost(p.to!, p.assetOut!)) > native - FEE_PER_TX) {
      return { ok: false, error: "insufficient lamports for the rent of a new token account", fee: FEE_PER_TX, amountOut: null };
    }
    if (p.type === "swap") {
      const refused = this.transferRefused(wallet, p);
      if (refused) return { ok: false, error: `execution reverted: TRANSFER_FROM_FAILED (${refused})`, fee: FEE_PER_TX, amountOut: null };
      const out = this.amountOut(p.assetIn!, p.assetOut!, BigInt(p.amountIn!), p.venueDepthUsd ? Number(p.venueDepthUsd) : undefined);
      if (out < BigInt(p.minOut!)) {
        const error = "execution reverted: INSUFFICIENT_OUTPUT_AMOUNT";
        return { ok: false, error, fee: FEE_PER_TX, amountOut: out, failure: slippageRevert(error)! };
      }
      return { ok: true, error: null, fee: FEE_PER_TX, amountOut: out };
    }
    return { ok: true, error: null, fee: FEE_PER_TX, amountOut: null };
  }

  async sign(tx: PreparedTx, key: SecretKey, opts?: SignOptions): Promise<SignedTx> {
    const from = this.addressFromSecret(key);
    opts?.beforeSign?.();
    const nonce = this.nonces.get(from) ?? 0;
    this.nonces.set(from, nonce + 1);
    const raw = Buffer.from(JSON.stringify({ ...(tx.payload as object), nonce, signer: from })).toString("base64");
    const hash = `0x${createHash("sha256").update(raw).digest("hex")}`;
    this.signedOnly.add(hash);
    return { hash, raw, validity: { nonce } };
  }

  async broadcast(signed: SignedTx): Promise<undefined> {
    if (this.txs.has(signed.hash)) return;
    this.signedOnly.delete(signed.hash);
    const p = JSON.parse(Buffer.from(signed.raw, "base64").toString()) as Record<string, string>;
    const from = p.signer!;
    const fail = this.failNextTxs > 0;
    if (fail) this.failNextTxs--;
    this.debit(from, NATIVE, FEE_PER_TX);
    const outs: MockTx["outs"] = [];
    if (!fail && p.type === "prepare") {
      this.debit(from, NATIVE, MOCK_ACCOUNT_RENT); // a deposit locked in the recipient's new account, not a fee
      if (!this.setupNeverLands) this.prepared.add(key(p.recipient!, p.asset!));
    }
    if (!fail) this.moveAllowance(from, p);
    if (!fail && p.type === "swap") {
      const amountIn = BigInt(p.amountIn!);
      const out = this.amountOut(p.assetIn!, p.assetOut!, amountIn, p.venueDepthUsd ? Number(p.venueDepthUsd) : undefined);
      const rent = await this.accountSetupCost(p.to!, p.assetOut!);
      if (rent > 0n) this.debit(from, NATIVE, rent); // locked in the new account: a deposit, not a fee
      this.debit(from, p.assetIn!, amountIn);
      this.credit(p.to!, p.assetOut!, out);
      outs.push({ owner: p.to!.toLowerCase(), asset: p.assetOut!, amount: out });
    } else if (!fail && p.type === "transfer") {
      this.debit(from, p.asset!, BigInt(p.amount!));
      this.credit(p.to!, p.asset!, BigInt(p.amount!));
      outs.push({ owner: p.to!.toLowerCase(), asset: p.asset!, amount: BigInt(p.amount!) });
    }
    if (!fail && p.type === "sweep")
      for (const i of sweepItems(p)) {
        this.debit(from, i.asset, i.amount);
        this.credit(p.to!, i.asset, i.amount);
        outs.push({ owner: p.to!.toLowerCase(), asset: i.asset, amount: i.amount });
      }
    const height = this.nextHeight();
    this.txs.set(signed.hash, { from, sentAt: Date.now(), height, status: fail ? "failed" : "confirmed", outs });
    // Like a real chain: what lands on someone other than the sender is an incoming transfer for that address's scan.
    for (const o of outs) {
      if (o.owner === from.toLowerCase()) continue;
      this.deposits.push({
        to: o.owner,
        txHash: signed.hash,
        logIndex: o.asset === NATIVE ? -1 : 0,
        asset: o.asset,
        amount: o.amount,
        from,
        height,
        timestamp: Date.now(),
      });
    }
  }

  async getTxStatus(signed: SignedTx, watch?: { owner: string; asset: string; also?: readonly string[] }): Promise<TxStatus> {
    const t = this.txs.get(signed.hash);
    if (!t) return this.signedOnly.has(signed.hash) ? { state: "pending" } : { state: "expired" };
    if (Date.now() < t.sentAt + this.confirmMs) return { state: "pending" };
    if (t.status === "failed") return { state: "failed", fee: FEE_PER_TX, error: "execution reverted" };
    const got = (asset: string) =>
      watch ? t.outs.filter((o) => o.owner === watch.owner.toLowerCase() && o.asset === asset).reduce((s, o) => s + o.amount, 0n) : null;
    const alsoOut = watch?.also?.map(got);
    return { state: "confirmed", fee: FEE_PER_TX, height: t.height, amountOut: watch ? got(watch.asset) : null, ...(alsoOut ? { alsoOut } : {}) };
  }

  async provesNeverLanded(signed: SignedTx): Promise<boolean> {
    return !this.txs.has(signed.hash) && !this.signedOnly.has(signed.hash);
  }

  async analyzeToken(asset: string): Promise<RiskFlag[]> {
    if (asset === MOCK_TOKENS[4]!.address) {
      return [
        { code: "honeypot", severity: "danger", message: "Simulated sell reverts: tokens cannot be sold back" },
        { code: "low_liquidity", severity: "warn", message: "Pool liquidity under $1,000" },
      ];
    }
    return [];
  }

  isValidAddress(address: string): boolean {
    return /^0x[0-9a-fA-F]{40}$/.test(address);
  }
  addressFromSecret(key: SecretKey): string {
    if (key.length !== 32) throw new Error("Mock secret must be 32 bytes");
    return `0x${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
  }
  generateKey(): { address: string; secret: SecretKey } {
    const secret = new Uint8Array(randomBytes(32));
    return { address: this.addressFromSecret(secret), secret };
  }
  parseSecret(input: string): SecretKey {
    const hex = input.trim().replace(/^0x/, "");
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error("Expected a 32-byte hex key");
    return new Uint8Array(Buffer.from(hex, "hex"));
  }

  private priceOf(asset: string): number {
    if (asset === NATIVE) return MOCK_NATIVE_PRICE_USD;
    const t = findMockToken(asset);
    if (!t) throw new Error(`Unknown mock token ${asset}`);
    return t.priceUsd;
  }
  private decimalsOf(asset: string): number {
    if (asset === NATIVE) return 18;
    const t = findMockToken(asset);
    if (!t) throw new Error(`Unknown mock token ${asset}`);
    return t.decimals;
  }
  private depthOf(asset: string): number {
    return (asset === NATIVE ? undefined : findMockToken(asset)?.poolDepthUsd) ?? POOL_DEPTH_USD;
  }
  /** Constant-product pool with POOL_DEPTH_USD on each side (or a registered token's own depth: the thinner side sets it), 0.3% fee. */
  private amountOut(assetIn: string, assetOut: string, amountIn: bigint, depthUsd?: number): bigint {
    const depth = depthUsd ?? this.pairDepthUsd.get(`${assetIn}>${assetOut}`.toLowerCase()) ?? Math.min(this.depthOf(assetIn), this.depthOf(assetOut));
    const reserveIn = (BigInt(Math.round((depth / this.priceOf(assetIn)) * 1e6)) * 10n ** BigInt(this.decimalsOf(assetIn))) / 1_000_000n;
    const reserveOut = (BigInt(Math.round((depth / this.priceOf(assetOut)) * 1e6)) * 10n ** BigInt(this.decimalsOf(assetOut))) / 1_000_000n;
    const inWithFee = amountIn * 997n;
    return (inWithFee * reserveOut) / (reserveIn * 1000n + inWithFee);
  }
  private credit(owner: string, asset: string, amount: bigint) {
    const k = key(owner, asset);
    this.balances.set(k, (this.balances.get(k) ?? 0n) + amount);
  }
  private debit(owner: string, asset: string, amount: bigint) {
    const k = key(owner, asset);
    this.balances.set(k, (this.balances.get(k) ?? 0n) - amount);
  }
}

const sweepItems = (p: Record<string, string>) =>
  (JSON.parse(p.items!) as { asset: string; amount: string }[]).map((i) => ({ asset: i.asset, amount: BigInt(i.amount) }));
const key = (owner: string, asset: string) => `${owner.toLowerCase()}:${asset.toLowerCase()}`;
