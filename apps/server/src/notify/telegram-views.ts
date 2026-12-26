import {
  CASH,
  CHAINS,
  errorCodeInfo,
  errorCodeOf,
  explorerUrl,
  formatUnits,
  itemChain,
  NATIVE,
  redactSecrets,
  rollup,
  rollupBy,
  transferErrorCode,
  UNKNOWN_ERROR_CODE,
  type BooksReport,
  type BridgeState,
  type ChainKey,
  type DvfCode,
  type Portfolio,
  type TelegramNotifications,
  type TransferRequest,
} from "@diversify/shared";
import { createHash } from "node:crypto";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Config } from "../config.ts";
import { getBridgeOp, moveRetry, type BridgeOpRow } from "../db/bridge-store.ts";
import { NOT_CONVERSION, type ExecutionRow, type Store, type StrategyRow } from "../db/store.ts";
import { addressBook } from "../engine/address-book.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { portfolio } from "../engine/portfolio.ts";
import type { PriceService } from "../engine/prices.ts";
import type { BatchScheduler } from "../engine/scheduler.ts";
import type { Vault } from "../vault/vault.ts";
import { portfolioPicture, type PortfolioCard } from "./portfolio-card.ts";
import type { Picture } from "./telegram-chat.ts";
import { truncate, type TransferItem } from "./telegram-format.ts";
import {
  ACTIVITY_PAGE,
  activityScreen,
  addressScreen,
  agentsScreen,
  countNeeds,
  dayCard,
  gasNeed,
  homeScreen,
  isQuiet,
  needsScreen,
  portfolioScreen,
  strategiesScreen,
  strategyScreen,
  wholePortfolioScreen,
  type AddressBlock,
  type DailySummary,
  type DayTotals,
  type Holding,
  type JournalEntry,
  type NeedsView,
  type PortfolioView,
  type Screen,
  type TransferEnd,
} from "./telegram-screens.ts";

/** What the bot's screens show, read from the database, the books and the chains. Nothing here changes anything. */

export interface ViewDeps {
  config: Pick<Config, "allowLive">;
  store: Store;
  vault: Vault;
  chains: ChainRegistry;
  prices: PriceService;
  scheduler: BatchScheduler;
  /** Whether the locked vault holds back buys on this chain (app.ts). */
  cantSign?: (chain: ChainKey) => boolean;
  /** The last check of the books and of what is stuck. */
  books?: () => Pick<BooksReport, "mismatches" | "stuck">;
}

/** Pages turned and buttons pressed in a row read the prices and the chains once. */
const FRESH_MS = 60_000;
const DAY_MS = 86_400_000;
const PICTURE_DAYS = 30;
const JOURNAL_MAX = 200;
/** Buys that ended lately, however long ago they were planned; an older row touched again is not news. */
const PLANNED_BEFORE_MS = 30 * DAY_MS;

export class BotViews {
  private deps: ViewDeps;
  private now: () => Date;
  private kept = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(deps: ViewDeps, now: () => Date) {
    this.deps = deps;
    this.now = now;
  }

  isPaperNow(): boolean {
    return !(this.deps.config.allowLive && this.deps.store.getSettings().tradingMode === "live");
  }

  /** The value read less than a minute ago, or a new one. A failed read is not kept. */
  private fresh<T>(key: string, read: () => Promise<T>): Promise<T> {
    const now = this.now().getTime();
    const kept = this.kept.get(key);
    if (kept && now - kept.at < FRESH_MS && now >= kept.at) return kept.value as Promise<T>;
    const value = read();
    this.kept.set(key, { at: now, value });
    value.catch(() => this.kept.delete(key));
    return value;
  }
  /** A button that says "Refresh" means it. */
  forget(): void {
    this.kept.clear();
  }

  /** The same figures as the panel's portfolio page. Real and test trades are never added up. */
  private bought(): Promise<Portfolio> {
    const mode = this.isPaperNow() ? "paper" : "live";
    return this.fresh(`portfolio:${mode}`, async () => portfolio(this.deps, { mode }));
  }

  // ------------------------------------------------------------------ screens

  /** `since`: when the day began, as on the day's card. */
  async home(since: Date): Promise<Screen> {
    const { store, scheduler } = this.deps;
    const open = this.openStrategies();
    const on = open.filter((s) => s.enabled);
    const pots = await Promise.all(open.map((s) => this.pot(s)));
    const next = on
      .flatMap((s) => {
        const at = scheduler.state(s).nextRunAt;
        return at ? [{ name: s.name, at: new Date(at) }] : [];
      })
      .sort((a, b) => a.at.getTime() - b.at.getTime())[0];
    return homeScreen(
      {
        paper: this.isPaperNow(),
        killSwitch: store.getSettings().killSwitch,
        needs: countNeeds(this.needsView()),
        on: on.length,
        strategies: open.length,
        potUsd: pots.reduce<number | null>((sum, p) => (sum === null || p.usd === null ? null : sum + p.usd), 0),
        next: next ?? null,
        today: this.totals(since, null),
      },
      this.now(),
    );
  }

  async portfolio(): Promise<Screen> {
    return portfolioScreen(await this.portfolioView(), this.now());
  }
  async wholePortfolio(): Promise<Screen> {
    return wholePortfolioScreen(await this.portfolioView(), this.now());
  }
  private async portfolioView(): Promise<PortfolioView> {
    const p = await this.bought();
    return { paper: p.mode === "paper", total: rollup(p.positions), holdings: holdingsOf(p), stale: staleOf(p), skipped: p.skipped };
  }

  /** The picture of the panel; null when it can't be made, because the panel has to work without it. */
  async picture(): Promise<Picture | null> {
    const view = await this.portfolioView().catch(() => null);
    if (!view) return null;
    const { paper, total, holdings } = view;
    const some = holdings.length > 0;
    const card: PortfolioCard = {
      paper,
      valueUsd: some ? total.valueUsd : null,
      pnlUsd: some ? total.pnlUsd : null,
      pnlPct: total.pnlPct,
      daily: this.boughtByDay(paper),
      holdings: total.valueUsd > 0 ? holdings.map((h) => ({ symbol: h.symbol, share: h.valueUsd / total.valueUsd })) : [],
    };
    // To the cent and the tenth of a percent, as it is drawn: a price that moved less is the same picture.
    const drawn = JSON.stringify(card, (key, v: unknown) => (typeof v === "number" ? Number(v.toFixed(key === "share" ? 3 : 2)) : v));
    return { hash: createHash("sha256").update(drawn).digest("hex").slice(0, 24), png: () => portfolioPicture(card) };
  }

  /** USD bought on each of the last days, today last. */
  private boughtByDay(paper: boolean): number[] {
    const today = this.now().getTime();
    const days = Array.from({ length: PICTURE_DAYS }, (_, i) => new Date(today - (PICTURE_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10));
    const rows = this.deps.store.db
      .prepare(
        `SELECT substr(created_at, 1, 10) day, COALESCE(SUM(usd_value), 0) usd FROM executions
         WHERE kind IN ('auto_buy','manual_buy') AND status = 'confirmed' AND ${NOT_CONVERSION} AND mode = ? AND created_at >= ? GROUP BY day`,
      )
      .all(paper ? "paper" : "live", days[0] ?? "") as { day: string; usd: number }[];
    const byDay = new Map(rows.map((r) => [r.day, Number(r.usd)]));
    return days.map((d) => byDay.get(d) ?? 0);
  }

  activity(page: number): Screen {
    const entries = this.journal({ from: new Date(0), to: null, limit: ACTIVITY_PAGE + 1, offset: page * ACTIVITY_PAGE });
    return activityScreen(entries.slice(0, ACTIVITY_PAGE), page, entries.length > ACTIVITY_PAGE, this.isPaperNow(), this.now());
  }

  strategies(page = 0): Screen {
    const list = this.openStrategies().map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, chainName: this.chainsOf(s) }));
    return strategiesScreen(list, page, this.now());
  }

  async strategy(s: StrategyRow): Promise<Screen> {
    const { store, scheduler } = this.deps;
    const [pot, all] = await Promise.all([this.pot(s), this.bought()]);
    const state = scheduler.state(s);
    const own = all.positions.filter((x) => x.strategyId === s.id);
    return strategyScreen(
      {
        id: s.id,
        name: s.name,
        enabled: s.enabled,
        chainName: this.chainsOf(s),
        basket: basketIds(s)
          .map((id) => store.getBasket(id)?.name ?? "missing basket")
          .join(" → "),
        potUsd: pot.usd,
        potEmpty: pot.empty,
        waiting: pot.empty ? null : state.waitingReason,
        next: state.nextRunAt ? new Date(state.nextRunAt) : null,
        // What it keeps in stablecoins is its money too, but not a buy.
        performance: own.length
          ? { ...rollup(own), buys: rollup(own.filter((x) => x.address !== CASH)).buys, stale: staleOf({ assets: all.assets, positions: own }) }
          : null,
      },
      this.now(),
    );
  }

  async addresses(page: number): Promise<Screen> {
    return addressScreen(await this.fresh("addresses", () => this.readAddresses()), page, { paper: this.isPaperNow() }, this.now());
  }

  needs(): Screen {
    return needsScreen(this.needsView(), this.now());
  }

  agents(): Screen {
    const { store } = this.deps;
    const keys = store.db.prepare("SELECT id, name, scope, last_used_at FROM api_keys ORDER BY last_used_at DESC, created_at DESC").all() as {
      id: string;
      name: string;
      scope: string;
      last_used_at: string | null;
    }[];
    const names = new Map(keys.map((k) => [k.id, k.name]));
    const actions = store.listEvents({ type: "apikey.audit", limit: 5 }).map((e) => {
      const text = (k: string) => (typeof e.data?.[k] === "string" ? e.data[k] : "");
      return {
        at: new Date(e.ts),
        key: names.get(text("keyId")) ?? "a revoked key",
        what: `${text("method")} ${text("path").replace(/^\/api\//, "")}`,
        ok: Number(e.data?.status) < 400,
      };
    });
    return agentsScreen(
      { keys: keys.map((k) => ({ name: k.name, scope: k.scope, lastUsedAt: k.last_used_at ? new Date(k.last_used_at) : null })), actions },
      this.now(),
    );
  }

  // ------------------------------------------------------------------ the day's card

  dayCard(day: { day: string; since: Date; to: Date | null; over: boolean; show: TelegramNotifications; summary: DailySummary | null }): {
    text: string;
    quiet: boolean;
  } {
    const { show } = day;
    const view = {
      day: new Date(day.day),
      paper: this.isPaperNow(),
      totals: this.totals(day.since, day.to),
      entries: this.journal({ from: day.since, to: day.to, limit: JOURNAL_MAX, offset: 0, show }),
      running: day.over || !show.batches ? null : this.running(),
      show,
      summary: day.summary,
    };
    return { text: dayCard(view), quiet: isQuiet(view) };
  }

  /** What a day came to, with the all-time result as it is now. */
  async summary(from: Date, to: Date): Promise<DailySummary> {
    const p = await this.bought();
    const { pnlUsd, pnlPct } = rollup(p.positions);
    return { ...this.totals(from, to), pnlUsd, pnlPct, stale: staleOf(p), skipped: p.skipped };
  }

  private totals(from: Date, to: Date | null): DayTotals {
    const db = this.deps.store.db;
    const window = [from.toISOString(), (to ?? FOREVER).toISOString()] as const;
    const dep = db
      .prepare(`SELECT COUNT(*) n, COALESCE(SUM(usd_value), 0) usd FROM deposits WHERE detected_at >= ? AND detected_at < ? AND ${COUNTED_DEPOSIT}`)
      .get(...window) as { n: number; usd: number };
    const ex = db
      .prepare(
        `SELECT SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN 1 ELSE 0 END) buys,
         COALESCE(SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN usd_value END), 0) volume,
         COALESCE(SUM(fee_usd), 0) fees,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) failed
       FROM executions WHERE kind IN ('auto_buy','manual_buy') AND created_at >= ? AND updated_at >= ? AND updated_at < ? ${this.isPaperNow() ? "" : "AND mode = 'live'"}`,
      )
      .get(plannedSince(from), ...window) as { buys: number | null; volume: number; fees: number; failed: number | null };
    return {
      deposits: Number(dep.n),
      depositsUsd: Number(dep.usd),
      buys: Number(ex.buys ?? 0),
      volumeUsd: Number(ex.volume),
      feesUsd: Number(ex.fees),
      failed: Number(ex.failed ?? 0),
    };
  }

  private running(): { buys: number; transfers: number } {
    const db = this.deps.store.db;
    const count = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
    return {
      buys: count(
        "SELECT COUNT(*) n FROM executions WHERE +kind IN ('auto_buy','manual_buy') AND status IN ('pending','quoted','simulated','signed','submitted')",
      ),
      transfers: count(
        "SELECT COUNT(*) n FROM bridge_ops WHERE kind = 'lane' AND mode = 'live' AND state NOT IN ('PLANNED','REQUOTE_REQUIRED','RECOVERY_REQUIRED','DELIVERED','FAILED')",
      ),
    };
  }

  /** Deposits, finished buys and live transfers between a strategy's own chains, newest first. */
  private journal(q: {
    from: Date;
    to: Date | null;
    limit: number;
    offset: number;
    show?: Pick<TelegramNotifications, "deposits" | "confirmations" | "failures">;
  }): JournalEntry[] {
    const show = q.show ?? { deposits: true, confirmations: true, failures: true };
    const window = [q.from.toISOString(), (q.to ?? FOREVER).toISOString()];
    const ended = [...(show.confirmations ? ["'confirmed'"] : []), ...(show.failures ? ["'failed'", "'skipped'"] : [])];
    const parts: { sql: string; args: string[] }[] = [];
    if (show.deposits)
      parts.push({
        sql: `SELECT 'deposit' kind, id, detected_at at FROM deposits WHERE detected_at >= ? AND detected_at < ? AND ${COUNTED_DEPOSIT}`,
        args: window,
      });
    if (ended.length)
      parts.push({
        sql: `SELECT 'buy' kind, id, updated_at at FROM executions
              WHERE kind IN ('auto_buy','manual_buy') AND status IN (${ended.join(",")}) AND created_at >= ? AND updated_at >= ? AND updated_at < ?`,
        args: [plannedSince(q.from), ...window],
      });
    if (show.confirmations)
      parts.push({
        // One on its way is as old as its start: every look at it touches its row.
        sql: `SELECT 'transfer' kind, id, at FROM (
                SELECT id, CASE WHEN state IN ('DELIVERED','FAILED') THEN updated_at ELSE created_at END at FROM bridge_ops
                WHERE kind = 'lane' AND mode = 'live' AND state NOT IN ('PLANNED','REQUOTE_REQUIRED')
              ) WHERE at >= ? AND at < ?`,
        args: window,
      });
    if (parts.length === 0) return [];
    const rows = this.deps.store.db
      .prepare(`${parts.map((p) => p.sql).join(" UNION ALL ")} ORDER BY at DESC LIMIT ? OFFSET ?`)
      .all(...parts.flatMap((p) => p.args), q.limit, q.offset) as { kind: "deposit" | "buy" | "transfer"; id: string; at: string }[];
    return rows.flatMap((r) => {
      const entry = r.kind === "deposit" ? this.depositEntry(r.id) : r.kind === "buy" ? this.buyEntry(r.id) : this.transferEntry(r.id);
      return entry ? [{ at: new Date(r.at), ...entry } as JournalEntry] : [];
    });
  }

  private depositEntry(id: string): Entry<"deposit"> | null {
    const d = this.deps.store.getDeposit(id);
    if (!d) return null;
    return {
      kind: "deposit",
      amount: this.amount(d.chain, d.asset, d.amount),
      symbol: this.symbol(d.chain, d.asset),
      usdValue: d.usdValue,
      wallet: this.deps.store.walletRecord(d.walletId)?.label ?? "wallet",
      txUrl: explorerUrl(d.chain, "tx", d.txHash),
      simulated: d.simulated,
      pending: d.status === "pending",
    };
  }

  private buyEntry(id: string): Entry<"buy"> | null {
    const e = this.deps.store.getExecution(id);
    if (!e || (e.status !== "confirmed" && e.status !== "failed" && e.status !== "skipped")) return null;
    return {
      kind: "buy",
      status: e.status,
      strategy: this.strategyName(e) ?? "manual buy",
      amountIn: this.amount(e.chain, e.assetIn, e.amountIn),
      symbolIn: this.symbol(e.chain, e.assetIn),
      amountOut: e.actualOut && e.assetOut ? this.amount(e.chain, e.assetOut, e.actualOut) : null,
      // A measured amount is a receipt; without one the stored amount is the guaranteed minimum and is worded as such.
      atLeast: e.mode === "live" && e.params.outMeasured === false,
      symbolOut: e.assetOut ? this.symbol(e.chain, e.assetOut) : "?",
      paidTo: e.delivery === "direct" && e.toAddress ? this.recipientName(e.chain, e.toAddress) : null,
      reason: failureReason(e),
      txUrl: liveTx(e),
      paper: e.mode === "paper",
    };
  }

  private transferEntry(id: string): Entry<"transfer"> | null {
    const op = getBridgeOp(this.deps.store, id);
    if (!op) return null;
    const { end, received } = this.transferEnd(op);
    return { kind: "transfer", end, item: this.transferItem(op), received, reason: end === "failed" && op.error ? transferReason(op.state, op.error) : null };
  }

  /** How a lane transfer stands. Where the money was credited tells an arrival from a refund; none was when the owner settled it as lost. */
  private transferEnd(op: BridgeOpRow): { end: TransferEnd; received: string | null } {
    const { store } = this.deps;
    if (op.state === "RECOVERY_REQUIRED") return { end: "needs_owner", received: null };
    if (op.state === "FAILED") return { end: moveRetry(store, op) ? "retrying" : "failed", received: null };
    if (op.state !== "DELIVERED") return { end: "moving", received: null };
    const credit = store.db.prepare("SELECT wallet_id, amount FROM credits WHERE transferred_from = ?").get(op.id) as
      | { wallet_id: string; amount: string }
      | undefined;
    if (!credit) return { end: "settled", received: null };
    const refunded = credit.wallet_id === op.sourceWalletId;
    const [chain, asset] = refunded ? [op.sourceChain, op.sourceAsset] : [op.destChain, op.destAsset];
    return { end: refunded ? "refunded" : "delivered", received: `${this.amount(chain, asset, credit.amount)} ${this.symbol(chain, asset)}` };
  }

  // ------------------------------------------------------------------ pieces

  strategyName(e: ExecutionRow): string | null {
    return e.strategyId ? (this.deps.store.strategyRecord(e.strategyId)?.name ?? null) : null;
  }

  private openStrategies(): StrategyRow[] {
    return this.deps.store.listStrategies().filter((s) => !isClosed(s));
  }

  private chainsOf(s: StrategyRow): string {
    const chains = new Set([s.chain, ...this.deps.store.lanesOf(s).map((l) => l.chain)]);
    return [...chains].map((c) => CHAINS[c].name).join(", ");
  }

  /** Money waiting to be spent, priced on the chain of the wallet each credit is on (a strategy with lanes has a pot on each). */
  private async pot(s: StrategyRow): Promise<{ usd: number | null; empty: boolean }> {
    const { store, prices } = this.deps;
    const byAsset = new Map<string, { chain: ChainKey; asset: string; amount: bigint }>();
    for (const c of store.openCredits(s.id)) {
      const chain = store.getWallet(c.walletId)?.chain ?? s.chain;
      const k = `${chain}:${c.asset}`;
      const cur = byAsset.get(k) ?? { chain, asset: c.asset, amount: 0n };
      byAsset.set(k, { ...cur, amount: cur.amount + BigInt(c.amount) });
    }
    let usd: number | null = 0;
    for (const { chain, asset, amount } of byAsset.values()) {
      const v = await prices.valueUsd(chain, asset, amount).catch(() => null);
      usd = v === null || usd === null ? null : usd + v;
    }
    return { usd, empty: byAsset.size === 0 };
  }

  buysWait(): boolean {
    const { store, cantSign } = this.deps;
    return store.listStrategies().some((s) => s.enabled && (!cantSign || [s.chain, ...store.lanesOf(s).map((l) => l.chain)].some(cantSign)));
  }

  private needsView(): NeedsView {
    const { store, vault, chains, books } = this.deps;
    const vaultLocked = !vault.unlocked && this.buysWait();
    const report = books?.() ?? { mismatches: [], stuck: [] };
    const now = this.now().getTime();
    const requests = store.db.prepare("SELECT value FROM settings WHERE key LIKE 'transferreq:%'").all() as { value: string }[];
    return {
      vaultLocked,
      // Said once: money that waits for the vault is the locked vault.
      books: { mismatches: report.mismatches, stuck: report.stuck.filter((s) => !vaultLocked || s.reason !== "vault_locked") },
      chainsDown: chains
        .status()
        .filter((c) => c.enabled && !c.healthy && c.lastError)
        .map((c) => ({ name: c.name, error: c.lastError ? coded(c.lastError) : null })),
      transferRequests: requests.map((r) => JSON.parse(r.value) as TransferRequest).filter((t) => t.status === "pending" && Date.parse(t.expiresAt) > now)
        .length,
    };
  }

  /** Every enabled deposit address on a real chain, the strategies it feeds and its gas. Mock wallets are left out, as in the admin panel. */
  private async readAddresses(): Promise<AddressBlock[]> {
    const { store, chains } = this.deps;
    const reserves = store.getSettings().gasReserve;
    const wallets = store.listWallets().filter((w) => w.role === "deposit" && w.enabled && CHAINS[w.chain].kind !== "mock");
    return Promise.all(
      wallets.map(async (w): Promise<AddressBlock> => {
        const meta = CHAINS[w.chain];
        // A closed strategy gave the address back: another may have it now.
        const own = store.strategiesOnWallet(w.id).filter((s) => s.lifecycle !== "archived");
        // A strategy with lanes has a wallet, and tokens, on each of its chains: this wallet's are those of its chain.
        const tokensOf = (strategies: typeof own) =>
          new Set(
            strategies
              .flatMap((s) =>
                basketIds(s).flatMap((id) => {
                  const basket = store.getBasket(id);
                  const here = store.lanesOf(s).length > 0 ? basket?.items.filter((i) => basket && itemChain(i, basket) === w.chain) : basket?.items;
                  return here?.map((i) => i.token) ?? [];
                }),
              )
              .filter((t) => t !== CASH),
          );
        const basketName = (id: string) => store.getBasket(id)?.name ?? "missing basket";
        const allTokens = tokensOf(own);
        let gas: AddressBlock["gas"] = null;
        if (w.hasKey && chains.enabled(w.chain)) {
          try {
            const driver = chains.get(w.chain);
            const [native, fee] = await withTimeout(
              Promise.all([driver.getBalance(w.address, NATIVE), driver.estimateSwapFee("economy").catch(() => null)]),
              15_000,
            );
            const reserve = BigInt(reserves[w.chain] ?? meta.defaultGasReserve);
            const solana = meta.kind === "solana";
            // Two accounts per token only where tokens may be bought first and sent on; a direct buy needs the destination's alone.
            const forwarding = own.some((s) => s.destination.mode === "forward" && s.destination.delivery !== "direct_or_defer");
            const { short } = gasNeed({ solana, native, reserve, tokens: allTokens.size, forwarding });
            gas = {
              balance: formatUnits(native, meta.nativeDecimals, 4),
              symbol: meta.nativeSymbol,
              runway: fee && fee > 0n ? Number(native / fee) : null,
              topUp: short > 0n ? formatUnits(short, meta.nativeDecimals, 4) : null,
              newAccounts: solana ? allTokens.size * (forwarding ? 2 : 1) : 0,
            };
          } catch {
            gas = "unavailable";
          }
        }
        return {
          walletLabel: w.label,
          chainName: meta.name,
          address: w.address,
          explorerUrl: explorerUrl(w.chain, "address", w.address),
          gas,
          strategies: own.map((s) => ({
            name: s.name,
            enabled: s.enabled,
            basket: basketIds(s).map(basketName).join(" → "),
            tokens: tokensOf([s]).size,
          })),
        };
      }),
    );
  }

  /** A token's contract answers with any symbol and decimals it likes, of any length. */
  symbol(chain: ChainKey, asset: string): string {
    if (asset === NATIVE) return CHAINS[chain].nativeSymbol;
    return truncate(this.deps.store.getToken(chain, asset)?.symbol ?? `${asset.slice(0, 6)}…`, 16);
  }
  amount(chain: ChainKey, asset: string, value: string): string {
    const decimals = asset === NATIVE ? CHAINS[chain].nativeDecimals : this.deps.store.getToken(chain, asset)?.decimals;
    // Base units are never shown: without the decimals the amount is not known.
    return decimals === undefined ? "unknown amount" : truncate(formatUnits(value, decimals), 28);
  }

  /** The address-book name of a recipient, or its shortened address. */
  private recipientName(chain: ChainKey, address: string): string {
    const label = addressBook(this.deps.store).find((a) => a.chain === chain && a.address.toLowerCase() === address.toLowerCase())?.label;
    return label ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
  }

  transferItem(op: BridgeOpRow): TransferItem {
    const { store } = this.deps;
    return {
      strategy: op.kind === "lane" ? (store.strategyRecord(op.strategyId ?? "")?.name ?? "A deleted strategy") : null,
      amount: this.amount(op.sourceChain, op.sourceAsset, op.amount),
      symbol: this.symbol(op.sourceChain, op.sourceAsset),
      destSymbol: this.symbol(op.destChain, op.destAsset),
      fromChain: CHAINS[op.sourceChain].name,
      toChain: CHAINS[op.destChain].name,
    };
  }
}

type Entry<K extends JournalEntry["kind"]> = Omit<Extract<JournalEntry, { kind: K }>, "at">;

const FOREVER = new Date("9999-12-31T00:00:00Z");
/** What fed a pot: not what the engine set aside, nor the arrival of its own transfer between lanes. */
const COUNTED_DEPOSIT = "status != 'ignored' AND (note IS NULL OR note != 'lane:held')";
const plannedSince = (from: Date) => new Date(Math.max(0, from.getTime() - PLANNED_BEFORE_MS)).toISOString();

const basketIds = (s: StrategyRow) => (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds);

/** How many of the assets still held have no price now. */
function staleOf({ assets, positions }: Pick<Portfolio, "assets" | "positions">): number {
  const held = new Set(positions.filter((x) => x.quantity > 0).map((x) => x.assetId));
  return assets.filter((a) => a.stale && held.has(a.id)).length;
}

/** One row per asset over every strategy and chain, the most valuable first. */
export function holdingsOf(p: Pick<Portfolio, "assets" | "positions">): Holding[] {
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  return rollupBy(p.positions, (x) => x.assetId).map((r) => {
    const asset = assets.get(r.key);
    return {
      symbol: truncate(asset?.symbol ?? r.key, 16),
      valueUsd: r.valueUsd,
      putInUsd: r.investedUsd,
      pnlPct: r.pnlPct,
      stale: asset?.stale ?? false,
      sold: r.assets === 0,
    };
  });
}

export const liveTx = (e: ExecutionRow) => (e.txHash && e.mode === "live" ? explorerUrl(e.chain, "tx", e.txHash) : null);
export const failureReason = (e: ExecutionRow) => (e.error ? coded(e.error, typeof e.params.errorCode === "string" ? e.params.errorCode : null) : null);

/**
 * A failure's text led by its plain title and its public code ("No route for this token (DVF-BUY-001): …"), so the owner reads
 * what happened first and can still look the code up; the code comes before the text, which a short line may cut. An unrecognised one stays as it was: DVF-GEN-000 would only
 * make the line longer.
 */
export function coded(stored: string, hint: string | null = null): string {
  return withCode(stored, errorCodeOf(redactSecrets(stored), hint));
}
/** A transfer's: its state decides the code, since the same text means something else once the money has left. */
export const transferReason = (state: BridgeState, error: string): string => withCode(error, transferErrorCode({ state, error: redactSecrets(error) }));

function withCode(stored: string, code: DvfCode | null): string {
  // Redacted here whatever was stored: a message leaves the server.
  const text = redactSecrets(stored);
  return code && code !== UNKNOWN_ERROR_CODE ? `${errorCodeInfo(code).title} (${code}): ${text}` : text;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
