import { CHAINS, NATIVE } from "@diversify/shared";
import type { ChainKey, ChainKind, ChainMeta, DexId } from "@diversify/shared";
import {
  ContractFunctionExecutionError,
  TransactionReceiptNotFoundError,
  bytesToHex,
  hexToBytes,
  hexToString,
  isAddress,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  toEventSelector,
} from "viem";
import type { Address, Hex, TransactionReceipt, TransactionSerialized } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { CoinShort, DirectUnsupportedError } from "../types.ts";
import type {
  CctpEvmReader,
  ChainDriver,
  FeeLevel,
  PreparedTx,
  ReadOnlyQuote,
  ReadOptions,
  RiskFlag,
  ScanDepositsOptions,
  ScanResult,
  SecretKey,
  SignOptions,
  SignedTx,
  SimulationResult,
  SwapBuildOptions,
  SwapQuote,
  SwapQuoteRequest,
  TokenMeta,
  TransferFacts,
  TransferFee,
  TxStatus,
  VaultSupport,
} from "../types.ts";
import { blockStateAbi, erc20Abi, erc20Bytes32Abi, permit2Abi, transferEvent, withdrawalEvent } from "./abis.ts";
import { analyzeEvmToken, transferRuleRisk } from "./analyze.ts";
import { MULTICALL3, createEvmClient } from "./client.ts";
import { TransferLogs } from "./logs.ts";
import type { EvmClient } from "./client.ts";
import { evmChainConfig, isEvmChainKey } from "./dexes.ts";
import type { Dex, EvmChainConfig } from "./dexes.ts";
import { NoRouteError, NotTokenError, errorText, isExecutionFailure, revertReason, rpcReason, slippageRevert } from "./errors.ts";
import { mapLimit } from "./util.ts";
import {
  FEE_CACHE_MS,
  GAS_BUFFER_DEN,
  GAS_BUFFER_NUM,
  NATIVE_TRANSFER_GAS,
  TOKEN_TRANSFER_GAS,
  TYPICAL_APPROVAL_GAS,
  TYPICAL_SWAP_GAS,
  assertUnderCeiling,
  feesFor,
  loadFeeSnapshot,
  signingRoom,
} from "./fees.ts";
import type { FeeSnapshot } from "./fees.ts";
import { candidatePaths, minOutFor, priceImpactBps, referenceAmount, toAddress } from "./math.ts";
import { bestRoute, quoteRoute, routeLabel } from "./quote.ts";
import type { RouteQuote } from "./quote.ts";
import { baselineOf, readLogs, scanDeposits, tokensReadTo } from "./scan.ts";
import type { ScanLog, ScanOptions, ScanSource } from "./scan.ts";
import { QUOTE_MAX_AGE_MS, SWAP_DEADLINE_SECONDS, approveTx, callTx, checkedQuote, parseTxPayload, permit2ApproveTx, swapTx, transferTx } from "./swap.ts";
import type { SwapPayload } from "./swap.ts";
import { EvmCctp } from "./cctp.ts";
import { KyberApiClient } from "./kyber-api.ts";
import { KYBER_ROUTER, KyberGuardError, assertKyberPays, assertSafeKyberSwap, kyberPaysWallet } from "./kyber-guard.ts";
import { KyberQuotePayload, KyberVenue, isKyberPayload } from "./kyber-venue.ts";
import { UniswapApiClient } from "./uniswap-api.ts";
import { PERMIT2, UNIVERSAL_ROUTER, UniswapGuardError, assertSafeUniswapSwap } from "./uniswap-guard.ts";
import { UniswapQuotePayload, UniswapVenue, isUniswapPayload } from "./uniswap-venue.ts";
import { VENUE_OFF, chooseAmong, feeInOut, netOut, type VenueLog, type VenueSetting } from "../venue.ts";
import { EvmVault } from "./vault.ts";

export interface EvmDriverOptions {
  chain: ChainKey;
  rpcUrls: string[];
  /** Blocks behind the head that count as final for deposits. */
  confirmations: number;
  /** Also detect incoming native-coin transfers by reading every block (default true). */
  scanNative?: boolean;
  /** Max block span of one eth_getLogs request (default 2000). */
  maxLogBlocks?: number;
  /** Max blocks read with full transactions per scanDeposits call (default 300). */
  maxNativeBlocks?: number;
  /** DiversifyVaultFactory on this chain (env DIVERSIFY_VAULT_FACTORY_<CHAIN>); unset = vault mode not configured here. */
  vaultFactory?: string;
  /**
   * The Uniswap Trading API venue: its key (without one the venue does nothing), the owner's `venues.uniswapApi` setting (read at every quote,
   * default off) and where it says why a route was not used.
   */
  uniswapApi?: { apiKey?: string; settings?: () => VenueSetting; onVenue?: VenueLog; baseUrl?: string; minIntervalMs?: number };
  /**
   * The KyberSwap venue: its optional key, the owner's `venues.kyberswap` setting (read at every quote, default off) and where it says why a
   * route was not used. Absent: the venue is not wired in and Kyber is never asked. `client` is one shared by the drivers of both chains, so that
   * they keep to one rate limit between them (the limit is per caller, not per chain).
   */
  kyberApi?: {
    client?: KyberApiClient;
    apiKey?: string;
    settings?: () => VenueSetting;
    onVenue?: VenueLog;
    baseUrl?: string;
    minIntervalMs?: number;
    backoffMs?: number;
  };
}

const DEFAULT_FEE_LEVEL: FeeLevel = "standard";
const ALREADY_KNOWN = /already known|known transaction|already imported|already in mempool|already exists/;
const TRANSFER_TOPIC = toEventSelector(transferEvent);
const WITHDRAWAL_TOPIC = toEventSelector(withdrawalEvent);
const NONCE_TOO_LOW = /nonce too low|nonce is too low|nonce has already been used/;

const BEHIND = "The node has not seen this wallet's last transaction yet";
/** A node behind a load balancer is a block or two late: it is asked this often, `pollMs` apart, while others of the send wait their turn. */
const BEHIND_TRIES = 4;

/** Permit2's allowance for the router is good for half an hour, and is set again when less than ten minutes of it is left. */
const PERMIT2_VALID_SEC = 30 * 60;
const PERMIT2_MIN_REMAINING_SEC = 10 * 60;

/** Approvals are bounded by what the engine asks for; anything near 2^256 - 1 would be the "unlimited" approval this driver never makes. */
const MAX_APPROVAL = 2n ** 255n;

function nonceOf(raw: string): number | undefined {
  try {
    return parseTransaction(raw as TransactionSerialized).nonce;
  } catch {
    return undefined;
  }
}

function accountFromSecret(key: SecretKey) {
  if (key.length !== 32) throw new Error("EVM secret must be exactly 32 bytes");
  return privateKeyToAccount(bytesToHex(key));
}

function parseVaultFactory(chain: ChainKey, value: string | undefined): Address | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!isAddress(trimmed)) throw new Error(`EvmDriver(${chain}): vaultFactory is not a valid address`);
  return trimmed.toLowerCase() as Address;
}

function topicAddress(topic: Hex): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function bytes32ToString(value: Hex): string {
  // eslint-disable-next-line no-control-regex
  return hexToString(value, { size: 32 })
    .replace(/[\u0000-\u001f]/g, "")
    .trim();
}

/** Adapts a viem client, and the nodes' logs, to the narrow interface the scanner reads. */
function viemScanSource(client: EvmClient, transfers: TransferLogs, watched: () => Address[]): ScanSource {
  return {
    logSpan: () => transfers.span,
    async getTokenBalances(wallet, blockNumber) {
      const tokens = watched();
      const read = await client.multicall({
        allowFailure: true,
        blockNumber,
        contracts: tokens.map((address) => ({ address, abi: erc20Abi, functionName: "balanceOf" as const, args: [wallet as Address] as const })),
      });
      // multicall reports a node that doesn't answer as a failure of every call: nothing was read then.
      if (read.every((r) => r.status === "failure")) throw read[0]?.error ?? new Error("No token balance could be read");
      return new Map(tokens.map((t, i) => [t.toLowerCase(), read[i]?.status === "success" ? (read[i].result as bigint) : null]));
    },
    async getTransferLogs(wallet, fromBlock, toBlock, token): Promise<ScanLog[]> {
      const logs = await transfers.read(wallet as Address, fromBlock, toBlock, token as Address | undefined);
      const out: ScanLog[] = [];
      for (const log of logs) {
        const fromTopic = log.topics[1];
        // ERC-721 shares the Transfer signature but indexes the token id (4 topics, empty data): not a fungible deposit.
        if (log.topics.length !== 3 || !fromTopic || log.data.length !== 66) continue;
        out.push({
          token: log.address,
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          blockNumber: log.blockNumber,
          from: topicAddress(fromTopic),
          amount: BigInt(log.data),
        });
      }
      return out;
    },
    async getBlockWithTxs(blockNumber) {
      const block = await client.getBlock({ blockNumber, includeTransactions: true });
      return {
        timestamp: block.timestamp,
        transactions: block.transactions.map((t) => ({ hash: t.hash, from: t.from, to: t.to, value: t.value })),
      };
    },
    async getBlockTimestamp(blockNumber) {
      return (await client.getBlock({ blockNumber })).timestamp;
    },
    async getTx(hash) {
      const tx = await client.getTransaction({ hash: hash as Hex });
      return { from: tx.from, to: tx.to };
    },
    async getTxSucceeded(hash) {
      return (await client.getTransactionReceipt({ hash: hash as Hex })).status === "success";
    },
    async getAccountState(wallet, blockNumber, { code }) {
      const address = wallet as Address;
      const [balance, nonce, bytecode] = await Promise.all([
        client.getBalance({ address, blockNumber }),
        client.getTransactionCount({ address, blockNumber }),
        code ? client.getCode({ address, blockNumber }) : Promise.resolve("0x" as const),
      ]);
      return { balance, nonce, plain: code ? bytecode === undefined || bytecode === "0x" : null };
    },
  };
}

/** Gas estimates of one send asked at a time. */
const FACTS_CONCURRENCY = 6;

export class EvmDriver implements ChainDriver {
  readonly chain: ChainKey;
  readonly kind: ChainKind = "evm";
  readonly sharesApprovals = true;
  /** geth keeps this many executable transactions of one account whatever else its pool holds (legacypool.go, AccountSlots; read 2026-12-29). */
  readonly queuedTransfers = 16;
  readonly typicalSwapGas = TYPICAL_SWAP_GAS;
  /** Set on the chains whose blocks are faster than the engine's own tick (1.5 s); a look at one not mined yet is three requests. */
  readonly pollMs?: number;
  /** Non-custodial vault mode; `vault.factory()` is null until `vaultFactory` is configured. */
  readonly vault: VaultSupport;
  /** Reads for a CCTP bridge leg (allowance, nonce use, the message a burn emitted). */
  readonly cctp: CctpEvmReader;

  private readonly meta: ChainMeta;
  private readonly cfg: EvmChainConfig;
  private readonly client: EvmClient;
  private readonly confirmations: bigint;
  private readonly scanOptions: ScanOptions;
  private readonly transferLogs: TransferLogs;
  private readonly scanSource: ScanSource;
  private readonly tokenMetaCache = new Map<string, TokenMeta>();
  private readonly uniswap: UniswapVenue;
  private readonly kyber: KyberVenue;

  constructor(options: EvmDriverOptions) {
    if (!isEvmChainKey(options.chain)) throw new Error(`EvmDriver does not support chain "${options.chain}"`);
    const { confirmations } = options;
    if (!Number.isInteger(confirmations) || confirmations < 0) {
      throw new Error(`EvmDriver(${options.chain}): confirmations must be a non-negative integer`);
    }
    const maxLogBlocks = options.maxLogBlocks ?? 2000;
    const maxNativeBlocks = options.maxNativeBlocks ?? 300;
    if (!Number.isInteger(maxLogBlocks) || maxLogBlocks < 1 || !Number.isInteger(maxNativeBlocks) || maxNativeBlocks < 1) {
      throw new Error(`EvmDriver(${options.chain}): maxLogBlocks and maxNativeBlocks must be positive integers`);
    }

    this.chain = options.chain;
    this.meta = CHAINS[options.chain];
    this.cfg = evmChainConfig(options.chain);
    this.pollMs = this.cfg.pollMs;
    this.client = createEvmClient(options.chain, options.rpcUrls);
    this.confirmations = BigInt(confirmations);
    const api = options.uniswapApi;
    this.uniswap = new UniswapVenue({
      client: api?.apiKey ? new UniswapApiClient({ apiKey: api.apiKey, baseUrl: api.baseUrl, minIntervalMs: api.minIntervalMs }) : null,
      settings: api?.settings ?? (() => VENUE_OFF),
      cfg: this.cfg,
      nativeSymbol: this.meta.nativeSymbol,
      symbolOf: async (token) => (await this.symbolsOf([toAddress(token)]))(toAddress(token)),
      log: api?.onVenue ?? (() => undefined),
    });
    const kyberApi = options.kyberApi;
    this.kyber = new KyberVenue({
      client: kyberApi
        ? (kyberApi.client ??
          new KyberApiClient({ apiKey: kyberApi.apiKey, baseUrl: kyberApi.baseUrl, minIntervalMs: kyberApi.minIntervalMs, backoffMs: kyberApi.backoffMs }))
        : null,
      settings: kyberApi?.settings ?? (() => VENUE_OFF),
      cfg: this.cfg,
      nativeSymbol: this.meta.nativeSymbol,
      symbolOf: async (token) => (await this.symbolsOf([toAddress(token)]))(toAddress(token)),
      log: kyberApi?.onVenue ?? (() => undefined),
    });
    this.scanOptions = { scanNative: options.scanNative ?? true, maxLogBlocks, maxNativeBlocks };
    this.vault = new EvmVault({
      chainName: this.meta.name,
      client: this.client,
      cfg: this.cfg,
      factory: parseVaultFactory(options.chain, options.vaultFactory),
      factoryEnvName: `DIVERSIFY_VAULT_FACTORY_${options.chain.toUpperCase().replace(/-/g, "_")}`,
    });
    this.cctp = new EvmCctp(this.client);
    const watched = () => {
      const base = [this.cfg.wrappedNative.address, ...this.cfg.stables.map((s) => s.address)];
      return [...new Set([...base, ...this.extraWatched].map((a) => a.toLowerCase()))] as Address[];
    };
    this.transferLogs = new TransferLogs(options.chain, options.rpcUrls, watched);
    this.scanSource = viemScanSource(this.client, this.transferLogs, watched);
  }

  private extraWatched: string[] = [];
  /** Tokens whose deposits must be detected even when the RPC only allows address-filtered log queries. */
  setWatchedTokens(assets: string[]): void {
    this.extraWatched = assets.filter((a) => a !== NATIVE && isAddress(a, { strict: false }));
  }

  // --- heights and deposits -------------------------------------------------------------------

  getHead(): Promise<bigint> {
    return this.transferLogs.getHead();
  }

  async getSafeHeight(): Promise<bigint> {
    const safe = (await this.getHead()) - this.confirmations;
    return safe > 0n ? safe : 0n;
  }

  scanDeposits(wallet: string, fromCursor: string | null, toHeight: bigint, opts?: ScanDepositsOptions): Promise<ScanResult> {
    const ignoreSenders = opts?.ignoreSenders?.map(toAddress);
    return scanDeposits(this.scanSource, this.scanOptions, toAddress(wallet), fromCursor, toHeight, { ...opts, ignoreSenders });
  }

  // --- balances and token info ----------------------------------------------------------------

  getBalance(wallet: string, asset: string): Promise<bigint> {
    return this.balanceAt(wallet, asset);
  }

  async getScannedBalance(
    wallet: string,
    asset: string,
    at: { cursor: string; probe: string | null },
    senders: readonly string[],
    balance: bigint,
  ): Promise<bigint | null> {
    const scanned = asset === NATIVE ? BigInt(at.cursor) : tokensReadTo(at);
    const head = await this.transferLogs.highest();
    // The scan stood this far below the head already: a lower one is of nodes that are behind, and hides what happened since.
    if (head < scanned + this.confirmations) return null;
    if ((await this.balanceAt(wallet, asset, head)) !== balance) return null;
    if (asset !== NATIVE) {
      const { maxLogBlocks } = this.scanOptions;
      if (head - scanned > BigInt(maxLogBlocks)) return null;
      // Named, or a node that answers only for the watched tokens would leave its transfers out.
      const source: ScanSource = { ...this.scanSource, getTransferLogs: (w, from, to) => this.scanSource.getTransferLogs(w, from, to, asset) };
      const { to, logs } = await readLogs(source, wallet.toLowerCase(), scanned + 1n, head, BigInt(maxLogBlocks));
      if (to < head) return null;
      const arrived = logs.reduce((sum, l) => (l.token.toLowerCase() === asset.toLowerCase() ? sum + l.amount : sum), 0n);
      return balance > arrived ? balance - arrived : 0n;
    }
    // Coin leaves no logs: what the wallet held at the scan's position, if nothing was sent since. A plain account's is in the probe.
    const nonces = (blockNumber: bigint) => Promise.all(senders.map((s) => this.client.getTransactionCount({ address: toAddress(s), blockNumber })));
    const known = baselineOf(at);
    const [then, sentThen, sentNow] = await Promise.all([
      known?.balance ?? this.balanceAt(wallet, asset, scanned),
      known ? [known.nonce] : nonces(scanned),
      nonces(head),
    ]);
    return balance < then || sentThen.some((n, i) => n !== sentNow[i]) ? null : then;
  }

  private async balanceAt(wallet: string, asset: string, atHeight?: bigint): Promise<bigint> {
    const owner = toAddress(wallet);
    if (asset === NATIVE) return this.client.getBalance({ address: owner, blockNumber: atHeight });
    return this.client.readContract({
      address: toAddress(asset),
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
      blockNumber: atHeight,
    });
  }

  async getDecimals(assets: readonly string[]): Promise<Map<string, number>> {
    const results = await this.client.multicall({
      allowFailure: true,
      contracts: assets.map((asset) => ({ address: toAddress(asset), abi: erc20Abi, functionName: "decimals" as const })),
    });
    const out = new Map<string, number>();
    results.forEach((r, i) => {
      if (r.status === "success") out.set(assets[i]!, Number(r.result));
    });
    // multicall reports a node that doesn't answer as a failure of every call: that is no answer about any token.
    if (assets.length > 0 && out.size === 0) throw new Error(`No decimals could be read on ${this.meta.name}`);
    return out;
  }

  async getTokenMeta(asset: string): Promise<TokenMeta> {
    if (asset === NATIVE) {
      return { address: NATIVE, symbol: this.meta.nativeSymbol, name: this.meta.nativeSymbol, decimals: this.meta.nativeDecimals };
    }
    const address = toAddress(asset);
    const cached = this.tokenMetaCache.get(address);
    if (cached) return cached;

    const [symbol, name, decimals, symbol32, name32] = await this.client.multicall({
      allowFailure: true,
      contracts: [
        { address, abi: erc20Abi, functionName: "symbol" },
        { address, abi: erc20Abi, functionName: "name" },
        { address, abi: erc20Abi, functionName: "decimals" },
        { address, abi: erc20Bytes32Abi, functionName: "symbol" },
        { address, abi: erc20Bytes32Abi, functionName: "name" },
      ],
    });
    if (decimals.status !== "success") {
      throw new NotTokenError(`${address} is not an ERC-20 token on ${this.meta.name} (decimals() failed)`);
    }
    const text = (primary: typeof symbol, legacy: typeof symbol32): string => {
      if (primary.status === "success") return String(primary.result);
      return legacy.status === "success" ? bytes32ToString(legacy.result) : "";
    };
    const meta: TokenMeta = {
      address,
      symbol: text(symbol, symbol32) || "UNKNOWN",
      name: text(name, name32) || "Unknown token",
      decimals: decimals.result,
    };
    this.tokenMetaCache.set(address, meta);
    return meta;
  }

  // --- quoting and building ---------------------------------------------------------------------

  private enabledDexes(requested?: DexId[]): Dex[] {
    const wanted = new Set<DexId>(requested ?? this.meta.dexes);
    const dexes = this.cfg.dexes.filter((d) => wanted.has(d.id));
    if (dexes.length === 0) throw new Error(`No supported DEX on ${this.meta.name} for: ${[...wanted].join(", ")}`);
    return dexes;
  }

  private async symbolsOf(tokens: readonly Address[]): Promise<(token: Address) => string> {
    const known = new Map<string, string>([this.cfg.wrappedNative, ...this.cfg.stables].map((t) => [t.address.toLowerCase(), t.symbol]));
    await Promise.all(
      tokens
        .filter((t) => !known.has(t))
        .map(async (t) => {
          try {
            known.set(t, (await this.getTokenMeta(t)).symbol);
          } catch {
            // Cosmetic only: the route label falls back to a shortened address.
          }
        }),
    );
    return (token) => known.get(token) ?? shortAddress(token);
  }

  /**
   * The best on-chain route among the pinned DEXes, or, when a venue is on (the Uniswap Trading API: key and setting; KyberSwap: setting), the
   * venue's route if it pays at least its `minAdvantageBps` more and its transaction passed the guard; of several venues, the one paying most.
   * Pinned DEXes, vaults and direct delivery keep the on-chain routes.
   */
  async quote(req: SwapQuoteRequest): Promise<SwapQuote> {
    const uniswap = this.uniswap.usableFor(req) && !req.excludeVenues?.includes("uniswap-api");
    const kyber = this.kyber.usableFor(req) && !req.excludeVenues?.includes("kyberswap");
    const gasPrice = req.outPerNative === undefined ? null : await this.gasPriceNow();
    if (!uniswap && !kyber) return this.onChainQuote(req, gasPrice);
    const margin = (venue: { settings(): VenueSetting }) => req.venueMarginBps ?? venue.settings().minAdvantageBps;
    const pinned = this.onChainQuote(req, gasPrice);
    // KyberSwap builds a transaction only for a route that wins, so it needs to know what the pinned route pays.
    const pinnedOut = pinned.then(
      (q) => netOut(q, req.outPerNative),
      () => null,
    );
    const [onChain, ...answers] = await Promise.allSettled([
      pinned,
      ...(uniswap ? [this.uniswap.quote(req)] : []),
      ...(kyber ? [this.kyber.quote(req, { pinnedOut, marginBps: margin(this.kyber), gasPrice })] : []),
    ]);
    const marginBps = [...(uniswap ? [margin(this.uniswap)] : []), ...(kyber ? [margin(this.kyber)] : [])];
    return chooseAmong(
      onChain as PromiseSettledResult<SwapQuote>,
      answers.map((result, i) => ({ result: result as PromiseSettledResult<SwapQuote | null>, marginBps: marginBps[i]! })),
      gasPrice === null ? undefined : req.outPerNative,
    );
  }

  /** Wei per gas at the default level; null when it can't be read now (routes are then compared by output alone). */
  private async gasPriceNow(): Promise<bigint | null> {
    try {
      return feesFor(await this.feeSnapshot(FEE_CACHE_MS), DEFAULT_FEE_LEVEL).effectiveGasPrice;
    } catch {
      return null;
    }
  }

  /** The venues' own prices (UniswapX routes included) next to the on-chain routes: whether one can be bought through says `executable`. */
  async readOnlyQuotes(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> {
    return (await Promise.all([this.uniswap.readOnly(req), this.kyber.readOnly(req)])).flat();
  }

  private async onChainQuote(req: SwapQuoteRequest, gasPrice: bigint | null = null): Promise<SwapQuote> {
    if (req.amountIn <= 0n) throw new Error("amountIn must be positive");
    const nativeIn = req.assetIn === NATIVE;
    const nativeOut = req.assetOut === NATIVE;
    const wrapped = toAddress(this.cfg.wrappedNative.address);
    const tokenIn = nativeIn ? wrapped : toAddress(req.assetIn);
    // Native output is routed to the wrapped coin, which the swap transaction unwraps for the recipient.
    const tokenOut = nativeOut ? wrapped : toAddress(req.assetOut);
    if (tokenIn === tokenOut) throw new Error("assetIn and assetOut are the same asset (wrapping is not a swap)");

    const dexes = this.enabledDexes(req.dexes).filter((d) => !req.excludeVenues?.includes(d.id));
    if (dexes.length === 0) throw new NoRouteError(`No route on ${this.meta.name}: every DEX is left out of this quote`);
    const intermediates = [wrapped, ...this.cfg.stables.map((s) => toAddress(s.address))];
    const best = await bestRoute(this.client, dexes, candidatePaths(tokenIn, tokenOut, intermediates), req.amountIn, undefined, (gas) =>
      gasPrice === null ? 0n : feeInOut(gas * gasPrice, req.outPerNative),
    );

    const [priceImpact, symbolOf] = await Promise.all([this.priceImpact(best, req.amountIn), this.symbolsOf(best.route.tokens)]);
    const { dex } = best.route;
    const payload: SwapPayload = {
      v: 1,
      kind: best.route.dex.kind,
      path: best.route.tokens,
      fees: best.route.fees,
      nativeIn,
      nativeOut,
    };
    return {
      dex: best.route.dex.id,
      venues: [best.route.dex.id],
      assetIn: nativeIn ? NATIVE : tokenIn,
      assetOut: nativeOut ? NATIVE : tokenOut,
      amountIn: req.amountIn,
      expectedOut: best.out,
      minOut: minOutFor(best.out, req.slippageBps),
      priceImpactBps: priceImpact,
      // V3 tiers are in hundredths of a bp.
      routeFeeBps: dex.kind === "v2" ? dex.poolFeeBps * (best.route.tokens.length - 1) : best.route.fees.reduce((sum, fee) => sum + fee, 0) / 100,
      route: routeLabel(best.route, symbolOf, nativeOut ? this.meta.nativeSymbol : undefined),
      liquidityUsd: null,
      gasEstimate: gasPrice === null ? null : best.gas * gasPrice,
      swapGas: best.gas,
      payload,
      quotedAt: Date.now(),
    };
  }

  /** Re-quotes the winning route with a 1/1000 reference amount and compares the effective prices. */
  private async priceImpact(best: RouteQuote, amountIn: bigint): Promise<number | null> {
    const refIn = referenceAmount(amountIn);
    try {
      const refOut = await quoteRoute(this.client, best.route, refIn);
      return priceImpactBps(amountIn, best.out, refIn, refOut);
    } catch (err) {
      if (isExecutionFailure(err)) return null;
      throw err;
    }
  }

  /**
   * The Uniswap API's transaction, with the approvals it needs built here, never taken from the API: the token's allowance to Permit2 and
   * Permit2's allowance to the Universal Router, each for this swap's amount (or the total of the wallet's open buys of the token) and no more;
   * the second also expires in half an hour. The swap itself is the transaction the guard read when the quote was made, read again.
   * It pays the wallet; a recipient is served by the forward that follows the buy.
   */
  private async buildUniswapSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: SwapBuildOptions): Promise<PreparedTx[]> {
    if (!this.uniswap.active) throw new Error("The Uniswap venue was turned off after this quote; request a new one");
    const owner = toAddress(wallet);
    if (toAddress(recipient) !== owner) throw new DirectUnsupportedError("The Uniswap API's transactions are bought to the wallet and sent on afterwards");
    const age = Date.now() - quote.quotedAt;
    if (age > QUOTE_MAX_AGE_MS) throw new Error(`Quote is ${Math.round(age / 1000)}s old (limit ${QUOTE_MAX_AGE_MS / 1000}s); request a new one`);
    const { tx } = UniswapQuotePayload.parse(quote.payload);
    try {
      assertSafeUniswapSwap(tx, this.uniswap.intentOf({ ...quote, wallet: owner }, quote.minOut));
    } catch (err) {
      if (err instanceof UniswapGuardError) throw new Error(`Uniswap's transaction fails the safety check: ${err.message}`);
      throw err;
    }
    const txs: PreparedTx[] = [];
    if (quote.assetIn !== NATIVE) {
      const token = toAddress(quote.assetIn);
      const router = UNIVERSAL_ROUTER[this.cfg.evmChainId]!;
      const need = opts?.allowance !== undefined && opts.allowance > quote.amountIn ? opts.allowance : quote.amountIn;
      if (need >= MAX_APPROVAL) throw new Error("Refusing an unlimited approval");
      const held = await this.client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, PERMIT2] });
      if (held < need) {
        // USDT-style tokens refuse approve(non-zero -> non-zero), so clear a stale allowance first.
        if (held > 0n) txs.push(approveTx("approve-reset", token, PERMIT2, 0n, false));
        txs.push(approveTx("approve", token, PERMIT2, need, txs.length > 0));
      }
      const [permitted, expiration] = await this.client.readContract({
        address: PERMIT2,
        abi: permit2Abi,
        functionName: "allowance",
        args: [owner, token, router],
      });
      const nowSec = Math.floor(Date.now() / 1000);
      if (permitted < need || expiration <= nowSec + PERMIT2_MIN_REMAINING_SEC)
        txs.push(permit2ApproveTx(PERMIT2, token, router, need, nowSec + PERMIT2_VALID_SEC, txs.length > 0));
    }
    txs.push({ ...callTx("swap", toAddress(tx.to), tx.data as Hex, BigInt(tx.value), txs.length > 0), recipient: owner });
    return txs;
  }

  /**
   * KyberSwap's transaction, with the approval it needs built here, never taken from the API: the token's allowance to the pinned router for this
   * swap's amount (or the total of the wallet's open buys of the token) and no more. The swap itself is the transaction the guard read when the
   * quote was made, read again, and held to whom this buy pays: the wallet, or the recipient of a direct delivery, for which the quote must
   * have been asked (SwapQuoteRequest.recipient). The native coin is paid to the wallet only (see KyberVenue.usableFor).
   */
  private async buildKyberSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: SwapBuildOptions): Promise<PreparedTx[]> {
    // The owner may have turned the venue off since the quote: a quote taken while it was on is not signed after.
    if (!this.kyber.active) throw new Error("KyberSwap was turned off after this quote; request a new one");
    const owner = toAddress(wallet);
    const to = toAddress(recipient);
    const age = Date.now() - quote.quotedAt;
    if (age > QUOTE_MAX_AGE_MS) throw new Error(`Quote is ${Math.round(age / 1000)}s old (limit ${QUOTE_MAX_AGE_MS / 1000}s); request a new one`);
    const { tx } = KyberQuotePayload.parse(quote.payload);
    // A transaction built for the wallet can't be turned towards a recipient, nor can the coin be measured there: the owner's policy decides.
    if (to !== owner && (quote.assetOut === NATIVE || kyberPaysWallet(tx, owner)))
      throw new DirectUnsupportedError("This KyberSwap transaction was built to pay the wallet; its output is sent on afterwards");
    let paid: string;
    try {
      paid = assertSafeKyberSwap(tx, this.kyber.intentOf({ ...quote, wallet: owner, recipient: to }, quote.minOut)).recipient.toLowerCase();
    } catch (err) {
      if (err instanceof KyberGuardError) throw new Error(`KyberSwap's transaction fails the safety check: ${err.message}`);
      throw err;
    }
    const txs: PreparedTx[] = [];
    if (quote.assetIn !== NATIVE) {
      const token = toAddress(quote.assetIn);
      const router = KYBER_ROUTER[this.cfg.evmChainId]!;
      const need = opts?.allowance !== undefined && opts.allowance > quote.amountIn ? opts.allowance : quote.amountIn;
      if (need >= MAX_APPROVAL) throw new Error("Refusing an unlimited approval");
      const held = await this.client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, router] });
      if (held < need) {
        // USDT-style tokens refuse approve(non-zero -> non-zero), so clear a stale allowance first.
        if (held > 0n) txs.push(approveTx("approve-reset", token, router, 0n, false));
        txs.push(approveTx("approve", token, router, need, txs.length > 0));
      }
    }
    // Who the swap pays, read from its own bytes: the engine holds it against the recipient it chose, and sign() reads the bytes again.
    txs.push({ ...callTx("swap", toAddress(tx.to), tx.data as Hex, BigInt(tx.value), txs.length > 0), recipient: paid });
    return txs;
  }

  async buildSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: SwapBuildOptions): Promise<PreparedTx[]> {
    if (isUniswapPayload(quote.payload)) return this.buildUniswapSwap(quote, wallet, recipient, opts);
    if (isKyberPayload(quote.payload)) return this.buildKyberSwap(quote, wallet, recipient, opts);
    const { dex, payload } = checkedQuote(this.cfg, this.meta.name, quote);
    const nativeIn = quote.assetIn === NATIVE;

    const owner = toAddress(wallet);
    const to = toAddress(recipient);
    const txs: PreparedTx[] = [];

    // Direct delivery (to !== owner). V2 routers pay the recipient and check ITS balance gain against minOut (the fee-on-transfer
    // variants used here), so the net amount is enforced at the recipient. V3 routers check only what the pool paid out: a
    // token that takes a fee on transfer would deliver less and nothing would notice, so V3 pays a third party only for tokens
    // that can't change their own transfer rules (see transferRuleRisk).
    if (to !== owner && dex.kind === "v3" && !payload.nativeOut) {
      const risk = await this.cachedTransferRisk(toAddress(quote.assetOut));
      if (risk) throw new DirectUnsupportedError(`${dex.id} can't prove the recipient receives the full amount: ${risk}`);
    }

    if (!nativeIn) {
      const token = toAddress(quote.assetIn);
      // The allowance is the wallet's for this router, shared by every buy of the wallet from this token. A swap may use it only
      // when it also covers the other open buys (opts.allowance), so it never spends an amount approved for one of them; otherwise
      // it approves that total itself. Never less than this swap needs, never unlimited.
      const need = opts?.allowance !== undefined && opts.allowance > quote.amountIn ? opts.allowance : quote.amountIn;
      if (need >= MAX_APPROVAL) throw new Error("Refusing an unlimited approval");
      const allowance = await this.client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [owner, dex.router],
      });
      if (allowance < need) {
        // USDT-style tokens refuse approve(non-zero -> non-zero), so clear a stale allowance first.
        if (allowance > 0n) txs.push(approveTx("approve-reset", token, dex.router, 0n, false));
        txs.push(approveTx("approve", token, dex.router, need, txs.length > 0));
      }
    }
    const deadline = BigInt(Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS);
    // The swap states who it pays, so the engine can refuse to sign one that pays anyone else than it chose.
    txs.push({ ...swapTx({ dex, payload, amountIn: quote.amountIn, minOut: quote.minOut, recipient: to, deadline }, txs.length > 0), recipient: to });
    return txs;
  }

  private transferRisk = new Map<string, { at: number; risk: string | null }>();

  private async cachedTransferRisk(token: Address): Promise<string | null> {
    const hit = this.transferRisk.get(token);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit.risk;
    const risk = await transferRuleRisk(this.client, this.cfg, token);
    this.transferRisk.set(token, { at: Date.now(), risk });
    return risk;
  }

  async buildTransfer(wallet: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]> {
    toAddress(wallet);
    if (amount <= 0n) throw new Error("Transfer amount must be positive");
    return [transferTx(asset === NATIVE ? NATIVE : toAddress(asset), toAddress(to), amount)];
  }

  // --- simulation, signing, broadcasting -----------------------------------------------------------

  private feeCache: { at: number; snapshot: FeeSnapshot } | null = null;

  lastBaseFee(): { wei: bigint; at: number } | null {
    const cached = this.feeCache;
    return cached?.snapshot.model === "eip1559" ? { wei: cached.snapshot.baseFee, at: cached.at } : null;
  }

  /** One read of the fee market; `maxAgeMs` 0 forces a fresh read (signing), FEE_CACHE_MS allows reuse (estimates). */
  private async feeSnapshot(maxAgeMs: number): Promise<FeeSnapshot> {
    const cached = this.feeCache;
    if (cached && Date.now() - cached.at < maxAgeMs) return cached.snapshot;
    const snapshot = await loadFeeSnapshot(this.client, this.cfg.feeModel);
    this.feeCache = { at: Date.now(), snapshot };
    return snapshot;
  }

  async estimateSwapFee(level: FeeLevel): Promise<bigint> {
    return TYPICAL_SWAP_GAS * feesFor(await this.feeSnapshot(FEE_CACHE_MS), level).effectiveGasPrice;
  }

  approvalsThrough(router: string): number {
    return router === "uniswap-api" ? 2 : 1;
  }

  /**
   * One approval's fee; twice while the Uniswap API venue is on, since a swap through it approves the token to Permit2 and Permit2 to the
   * router. `count`: of exactly that many, for a caller that knows the router (approvalsThrough) or holds the built transactions.
   */
  async estimateApprovalFee(level: FeeLevel, count?: number): Promise<bigint> {
    const approvals = BigInt(count ?? (this.uniswap.active ? 2 : 1));
    return approvals * TYPICAL_APPROVAL_GAS * feesFor(await this.feeSnapshot(FEE_CACHE_MS), level).effectiveGasPrice;
  }

  async signingRoom(fee: bigint, level: FeeLevel): Promise<bigint> {
    return signingRoom(fee, feesFor(await this.feeSnapshot(FEE_CACHE_MS), level));
  }

  /** A send of `asset` at the typical gas of a native or ERC-20 transfer (not a swap's). */
  async estimateDeliveryFee(asset: string | null, level: FeeLevel, opts?: { fresh?: boolean }): Promise<bigint> {
    const gas = asset === NATIVE ? NATIVE_TRANSFER_GAS : TOKEN_TRANSFER_GAS;
    return gas * feesFor(await this.feeSnapshot(opts?.fresh ? 0 : FEE_CACHE_MS), level).effectiveGasPrice;
  }

  /** maxFee mirrors sign(): the node only accepts a tx whose sender holds value + gas limit × max fee per gas. */
  async estimateTransferFee(wallet: string, asset: string, to: string, level: FeeLevel): Promise<TransferFee> {
    const [probe] = await this.buildTransfer(wallet, asset, to, 1n);
    const { to: target, data, value } = parseTxPayload(probe!.payload);
    const [gas, snapshot] = await Promise.all([this.client.estimateGas({ account: toAddress(wallet), to: target, data, value }), this.feeSnapshot(0)]);
    const fees = feesFor(snapshot, level);
    const limit = (gas * GAS_BUFFER_NUM) / GAS_BUFFER_DEN;
    return { fee: gas * fees.effectiveGasPrice, maxFee: limit * (fees.type === "eip1559" ? fees.maxFeePerGas : fees.gasPrice) };
  }

  /** The balances of one block in one request, then each token's gas: only the token itself can tell it, and whether it lets the transfer go. */
  async transferFacts(wallet: string, to: string, assets: readonly string[], level: FeeLevel, opts: { atHeight?: bigint } = {}): Promise<TransferFacts[]> {
    const owner = toAddress(wallet);
    const tokens = assets.filter((a) => a !== NATIVE);
    const [coin, read, snapshot, head] = await Promise.all([
      this.client.getBalance({ address: owner }),
      this.client.multicall({
        allowFailure: true,
        contracts: tokens.map((a) => ({ address: toAddress(a), abi: erc20Abi, functionName: "balanceOf" as const, args: [owner] as const })),
      }),
      this.feeSnapshot(0),
      opts.atHeight === undefined ? null : this.client.getBlockNumber({ cacheTime: 0 }),
    ]);
    if (head !== null && head < opts.atHeight!) throw new Error(BEHIND); // head is read only with atHeight
    // multicall splits long lists and reports a request the node didn't answer as a failure of each call in it: nothing was read of those.
    const unanswered = read.find((r) => r.error instanceof ContractFunctionExecutionError && r.error.functionName === "aggregate3");
    if (unanswered) throw unanswered.error;
    const fees = feesFor(snapshot, level);
    const ceiling = fees.type === "eip1559" ? fees.maxFeePerGas : fees.gasPrice;
    const held = new Map(tokens.map((a, i) => [a, read[i]!])); // one answer per call
    return mapLimit(assets, FACTS_CONCURRENCY, async (asset): Promise<TransferFacts> => {
      const none = { asset, withheld: asset === NATIVE ? null : ("unknown" as const), rent: 0n, blocked: null, fee: 0n, maxFee: 0n };
      const got = held.get(asset);
      if (got?.status === "failure") return { ...none, balance: 0n, blocked: { code: "not_transferable", detail: "its contract does not tell the balance" } };
      const balance = got ? got.result : coin;
      if (balance === 0n) return { ...none, balance };
      const [probe] = await this.buildTransfer(wallet, asset, to, 1n);
      const { to: target, data, value } = parseTxPayload(probe!.payload);
      try {
        const gas = await this.client.estimateGas({ account: owner, to: target, data, value });
        return { ...none, balance, fee: gas * fees.effectiveGasPrice, maxFee: ((gas * GAS_BUFFER_NUM) / GAS_BUFFER_DEN) * ceiling };
      } catch (err) {
        if (!isExecutionFailure(err)) throw err;
        return { ...none, balance, blocked: { code: "not_transferable", detail: revertReason(err) } };
      }
    });
  }

  async simulate(tx: PreparedTx, wallet: string, opts?: ReadOptions): Promise<SimulationResult> {
    const { to, data, value } = parseTxPayload(tx.payload);
    // Vault mode: the operator sends the transaction, the wallet argument is only the vault that holds the funds.
    const account = toAddress(tx.from ?? wallet);
    // Pinned to the block the tx depends on (see ReadOptions): "latest" on a node one block behind is the state before it.
    const blockNumber = opts?.atBlock;
    try {
      await this.client.call({ account, to, data, value, blockNumber });
      const [gas, snapshot] = await Promise.all([this.client.estimateGas({ account, to, data, value, blockNumber }), this.feeSnapshot(0)]);
      const { effectiveGasPrice } = feesFor(snapshot, DEFAULT_FEE_LEVEL);
      return { ok: true, error: null, fee: gas * effectiveGasPrice, gas, amountOut: null };
    } catch (err) {
      if (!isExecutionFailure(err)) throw err;
      const error = revertReason(err);
      const failure = tx.label === "swap" ? slippageRevert(error) : undefined;
      return { ok: false, error, fee: null, amountOut: null, ...(failure ? { failure } : {}) };
    }
  }

  maxCost({ raw }: SignedTx): bigint {
    const { value = 0n, gas = 0n, maxFeePerGas, gasPrice = 0n } = parseTransaction(raw as TransactionSerialized);
    return value + gas * (maxFeePerGas ?? gasPrice);
  }

  /** The coin of `owner` in one answer with the block it is of: behind a load balancer two requests may ask two nodes. */
  private async coinSince(owner: Address, atHeight = 0n): Promise<bigint> {
    const state = { address: MULTICALL3, abi: blockStateAbi } as const;
    for (let asked = 0; asked < BEHIND_TRIES; asked++) {
      if (asked > 0) await new Promise((resolve) => setTimeout(resolve, this.pollMs));
      const [height, coin] = await this.client.multicall({
        allowFailure: false,
        contracts: [
          { ...state, functionName: "getBlockNumber" },
          { ...state, functionName: "getEthBalance", args: [owner] },
        ],
      });
      if (height >= atHeight) return coin;
    }
    throw new Error(BEHIND);
  }

  /** `opts.feeLevel` picks the bid for inclusion (default "standard"); see fees.ts for what each level pays. */
  async sign(tx: PreparedTx, key: SecretKey, opts?: SignOptions): Promise<SignedTx> {
    const account = accountFromSecret(key);
    if (tx.from !== undefined && toAddress(tx.from) !== account.address.toLowerCase()) {
      throw new Error(`This transaction must be signed by ${toAddress(tx.from)}, but the key belongs to ${account.address.toLowerCase()}`);
    }
    const { to, data, value, gas: fixedGas } = parseTxPayload(tx.payload);
    assertKyberPays(this.cfg.evmChainId, to, data, tx.recipient ?? tx.from ?? account.address);

    const estimateGas = async (): Promise<bigint> => {
      if (fixedGas !== undefined) return fixedGas;
      try {
        const estimate = await this.client.estimateGas({ account: account.address, to, data, value, blockNumber: opts?.atBlock });
        return (estimate * GAS_BUFFER_NUM) / GAS_BUFFER_DEN;
      } catch (err) {
        if (!isExecutionFailure(err)) throw err;
        throw new Error(`Transaction would fail: ${revertReason(err)}`, { cause: err });
      }
    };
    const nextNonce = async (): Promise<number> => {
      if (opts?.nonce !== undefined) return opts.nonce;
      const pending = await this.client.getTransactionCount({ address: account.address, blockTag: "pending" });
      return opts?.minNonce !== undefined && opts.minNonce > pending ? opts.minNonce : pending;
    };
    const waiting = opts?.waiting;
    const [nonce, gas, snapshot, coin] = await Promise.all([
      nextNonce(),
      estimateGas(),
      this.feeSnapshot(0),
      waiting ? this.coinSince(account.address, waiting.atHeight) : 0n,
    ]);
    const fees = feesFor(snapshot, opts?.feeLevel ?? DEFAULT_FEE_LEVEL);
    if (opts?.maxFee !== undefined) assertUnderCeiling(fees, opts.maxFee / gas);
    const most = gas * (fees.type === "eip1559" ? fees.maxFeePerGas : fees.gasPrice);
    if (waiting && coin < waiting.cost + value + most) throw new CoinShort(coin, most);
    opts?.beforeSign?.();

    const base = { chainId: this.cfg.evmChainId, nonce, gas, to, data, value };
    const raw =
      fees.type === "eip1559"
        ? await account.signTransaction({
            ...base,
            type: "eip1559",
            maxFeePerGas: fees.maxFeePerGas,
            maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
          })
        : await account.signTransaction({ ...base, type: "legacy", gasPrice: fees.gasPrice });
    return { hash: keccak256(raw), raw, validity: { nonce } };
  }

  async broadcast(signed: SignedTx): Promise<undefined> {
    try {
      await this.client.sendRawTransaction({ serializedTransaction: signed.raw as TransactionSerialized });
    } catch (err) {
      const text = errorText(err);
      if (ALREADY_KNOWN.test(text)) return;
      if (NONCE_TOO_LOW.test(text) && (await this.receiptOrNull(signed.hash as Hex))) return;
      // viem names every JSON-RPC -32000 "Missing or invalid parameters", whatever the node refused ("nonce too low", "replacement
      // transaction underpriced", "insufficient funds" …): the stored error keeps the node's own words and the nonce.
      const nonce = signed.validity.nonce ?? nonceOf(signed.raw);
      throw new Error(`Sending the transaction${nonce === undefined ? "" : ` with nonce ${nonce}`} failed: ${rpcReason(err)}`, { cause: err });
    }
  }

  private async receiptOrNull(hash: Hex): Promise<TransactionReceipt | null> {
    try {
      return await this.client.getTransactionReceipt({ hash });
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError) return null;
      throw err;
    }
  }

  async getTxStatus(signed: SignedTx, watch?: { owner: string; asset: string }): Promise<TxStatus> {
    const hash = signed.hash as Hex;
    let receipt = await this.receiptOrNull(hash);

    if (!receipt) {
      const raw = signed.raw as TransactionSerialized;
      const nonce = signed.validity.nonce ?? parseTransaction(raw).nonce;
      if (nonce === undefined) return { state: "pending" };
      const sender = await recoverTransactionAddress({ serializedTransaction: raw });
      // The nonce only counts as used once it is used at confirmation depth. Behind a load balancer the nonce read and the
      // receipt read can hit different nodes: one already past our block, the other not yet, which would make a mined tx look
      // replaced. A depth of `confirmations` blocks leaves every healthy node with the block and the receipt.
      // Not getHead(): that belongs to the log scan and waits 20 s for a node that hangs.
      const head = await this.client.getBlockNumber({ cacheTime: 0 });
      const settledBlock = head > this.confirmations ? head - this.confirmations : 0n;
      const settled = await this.client.getTransactionCount({ address: sender, blockNumber: settledBlock });
      if (settled <= nonce) return { state: "pending" };
      // The nonce is used: by us (mined between the two reads) or by another tx (ours can never land).
      receipt = await this.receiptOrNull(hash);
      if (!receipt) return { state: "expired" };
    }

    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    if (receipt.status !== "success") {
      const error = await this.failureReason(hash, receipt);
      const failure = slippageRevert(error);
      return { state: "failed", fee, error, height: receipt.blockNumber, ...(failure ? { failure } : {}) };
    }
    return { state: "confirmed", fee, height: receipt.blockNumber, amountOut: await this.receivedAmount(receipt, fee, watch) };
  }

  /** What `watch.owner` received of `watch.asset` in this tx: ERC-20 Transfer logs, or for the native coin the unwrap event / balance change; null when it can't be measured. */
  private async receivedAmount(receipt: TransactionReceipt, fee: bigint, watch?: { owner: string; asset: string }): Promise<bigint | null> {
    if (!watch) return null;
    if (watch.asset === NATIVE) return this.receivedNative(receipt, fee, toAddress(watch.owner));
    const token = toAddress(watch.asset);
    const owner = toAddress(watch.owner);
    let total = 0n;
    for (const log of receipt.logs) {
      const [topic0, , toTopic] = log.topics;
      if (log.address.toLowerCase() !== token || topic0 !== TRANSFER_TOPIC || log.topics.length !== 3 || !toTopic) continue;
      if (topicAddress(toTopic) === owner) total += BigInt(log.data);
    }
    return total;
  }

  /**
   * Native coin that reached `owner` in this tx. The router unwraps the swap output (a wrapped-native Withdrawal event) and
   * sends the coin on, so the owner's balance moved by that much, plus the fee when the owner sent the tx itself. Both
   * readings are upper bounds of what was bought (the event can include a router's other balance, the balance change a
   * deposit landing in the same block), so the lower one is the amount. Null when neither can be read.
   */
  private async receivedNative(receipt: TransactionReceipt, fee: bigint, owner: Address): Promise<bigint | null> {
    const wrapped = toAddress(this.cfg.wrappedNative.address);
    let unwrapped: bigint | null = null;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() === wrapped && log.topics[0] === WITHDRAWAL_TOPIC) unwrapped = (unwrapped ?? 0n) + BigInt(log.data);
    }
    let moved: bigint | null = null;
    try {
      const [after, before] = await Promise.all([
        this.client.getBalance({ address: owner, blockNumber: receipt.blockNumber }),
        this.client.getBalance({ address: owner, blockNumber: receipt.blockNumber - 1n }),
      ]);
      moved = after - before + (receipt.from.toLowerCase() === owner ? fee : 0n);
    } catch {
      // Historical state may be pruned on this node; the unwrap event alone still bounds what was received.
    }
    const readings = [unwrapped, moved].filter((v): v is bigint => v !== null);
    if (readings.length === 0) return null;
    const lowest = readings.reduce((a, b) => (a < b ? a : b));
    return lowest > 0n ? lowest : 0n;
  }

  /** Best effort: replay the failed tx just before its block to recover the revert reason. */
  private async failureReason(hash: Hex, receipt: TransactionReceipt): Promise<string> {
    try {
      const tx = await this.client.getTransaction({ hash });
      await this.client.call({
        account: tx.from,
        to: tx.to ?? undefined,
        data: tx.input,
        value: tx.value,
        blockNumber: receipt.blockNumber - 1n,
      });
    } catch (err) {
      if (isExecutionFailure(err)) return revertReason(err);
    }
    return "transaction reverted";
  }

  // --- token safety and keys ------------------------------------------------------------------------

  analyzeToken(asset: string): Promise<RiskFlag[]> {
    return analyzeEvmToken(
      {
        client: this.client,
        config: this.cfg,
        chainName: this.meta.name,
        dexes: this.enabledDexes(),
        getTokenMeta: (a) => this.getTokenMeta(a),
      },
      asset,
    );
  }

  isValidAddress(address: string): boolean {
    return isAddress(address);
  }

  addressFromSecret(key: SecretKey): string {
    return accountFromSecret(key).address.toLowerCase();
  }

  generateKey(): { address: string; secret: SecretKey } {
    const privateKey = generatePrivateKey();
    return { address: privateKeyToAccount(privateKey).address.toLowerCase(), secret: hexToBytes(privateKey) };
  }

  parseSecret(input: string): SecretKey {
    const hex = input.trim().replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new Error("Invalid EVM private key: expected 32 bytes of hex (64 characters, optional 0x prefix)");
    }
    const secret = hexToBytes(`0x${hex}`);
    try {
      privateKeyToAccount(bytesToHex(secret));
    } catch {
      // Deliberately no cause: nothing derived from the key may reach logs.
      throw new Error("Invalid EVM private key: not a valid secp256k1 scalar");
    }
    return secret;
  }
}
