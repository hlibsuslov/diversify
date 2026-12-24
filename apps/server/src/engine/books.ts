import { formatUnits, type BooksMismatch, type BooksReport, type StuckOperation, CHAINS, NATIVE, type ChainKey } from "@diversify/shared";
import { errorMessage, type ChainRegistry } from "../chains/registry.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { listBridgeOps } from "../db/bridge-store.ts";
import { publicExecution, type ExecutionRow, type Store, type TxRecord, type WalletRow } from "../db/store.ts";
import type { BridgeEngine } from "./bridge.ts";
import type { EventBus } from "../db/events.ts";
import { MAX_ATTEMPTS, type Executor } from "./executor.ts";
import { neverLanded } from "./landing.ts";
import { releaseClosedPot } from "./lifecycle.ts";
import { reconcile, type ReconciliationReport } from "./reconcile.ts";
import { isPotFunded, movesMoney, settleUnspent } from "./settlement.ts";
import { lastSentAt, stuckOperations, type ScanHealth } from "./stuck.ts";
import { committedFeeOf, committedOf } from "./withdrawals.ts";

/**
 * Keeps the books true without the owner: every few minutes it settles operations whose outcome the chain can prove, checks every
 * strategy's books (engine/reconcile.ts) and lists what is stuck (engine/stuck.ts). The last report is stored; the owner is told once
 * when something appears and once when the books agree again.
 *
 * Settling uses the machines that exist: a transaction that turned up is handed back to the executor (or the bridge), which reads it
 * like any other; one proven never to have landed (engine/landing.ts) gives its money back once, through settleUnspent. Without a
 * proof nothing moves: a repair stays the owner's decision.
 */

const EVERY_MS = 5 * 60_000;
const FIRST_MS = 60_000;
/** Balances cost an RPC call per wallet and asset: compared hourly, and once more to confirm a shortfall before telling the owner. */
const WALLETS_EVERY_MS = 60 * 60_000;
/** Nodes that lag have caught up by then, and the executor's own checks are over. */
const SETTLE_AFTER_MS = 10 * 60_000;
const PROOF_RETRY_MS = 10 * 60_000;
const PROOF_RETRY_CAP_MS = 6 * 60 * 60_000;
/** A buy of a pot is looked into until it is settled; an operation that claims no pot money, this long. */
const NO_POT_WINDOW_MS = 7 * 24 * 60 * 60_000;
const ENDED = ["failed", "skipped", "cancelled"] as const;
/** Told when they began (monitor.unchecked, monitor.scan, or when the strategy was turned on). */
export const TOLD_BY_ITSELF: ReadonlySet<StuckOperation["reason"]> = new Set([
  "deposits_unchecked",
  "deposits_left",
  "scan_waits_transfer",
  "scan_waits_own_transfer",
]);
const RETELL_MS = 6 * 60 * 60_000;
const KEY = "books:last";

interface Stored {
  report: BooksReport;
  /** What the owner knows to be wrong now. */
  open: string[];
  /** When each problem was last told (Unix ms): one that comes and goes is not told again before RETELL_MS. */
  told: Record<string, number>;
  /** Shortfalls seen once, not confirmed by a second look yet. */
  suspected: string[];
}

export interface BooksDeps {
  store: Store;
  chains: ChainRegistry;
  executor: Pick<Executor, "exclusive">;
  bridge: Pick<BridgeEngine, "resume">;
  bus: Pick<EventBus, "log" | "publish">;
  vault: { unlocked: boolean; lockedSince: number };
  /** Whether the locked vault holds back buys on this chain (app.ts). */
  cantSign?: (chain: ChainKey) => boolean;
  scans?: () => ScanHealth[];
  now?: () => number;
}

export const mismatchKey = (m: BooksMismatch) => `${m.kind}:${m.strategyId ?? m.walletId}:${m.asset}`;
/** A locked vault or an empty gas balance is one thing to tell, however many operations wait for it. */
export const stuckKey = (s: StuckOperation) =>
  s.reason === "vault_locked" ? s.reason : s.reason === "needs_gas" ? `${s.reason}:${s.walletId}` : `${s.reason}:${s.id}`;

export class BooksWatch {
  private deps: BooksDeps;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private running: Promise<BooksReport> | null = null;
  /** When an operation without a proof is looked into again. */
  private retry = new Map<string, { at: number; tries: number }>();

  constructor(deps: BooksDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  start(): void {
    this.stopped = false;
    const next = (ms: number) => {
      if (this.stopped) return;
      this.timer = setTimeout(
        () =>
          void this.tick()
            .catch((err: unknown) => this.deps.bus.log("warn", "books.check", `The books could not be checked: ${errorMessage(err)}`))
            .finally(() => next(EVERY_MS)),
        ms,
      );
    };
    next(FIRST_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async drain(timeoutMs: number): Promise<void> {
    await Promise.race([this.running?.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }

  last(): BooksReport {
    return this.stored()?.report ?? { checkedAt: null, walletsCheckedAt: null, agree: true, mismatches: [], stuck: [], unbacked: [] };
  }

  private stored(): Stored | null {
    return this.deps.store.getKv<Stored>(KEY);
  }

  /** One pass: settle what is proven, check, store, tell. */
  tick(): Promise<BooksReport> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<BooksReport> {
    await this.settleProven();
    const before = this.stored();
    const walletsDue =
      !before?.report.walletsCheckedAt || before.suspected.length > 0 || this.now() - Date.parse(before.report.walletsCheckedAt) >= WALLETS_EVERY_MS;
    const ledger = await withRpcPriority(2, () => reconcile(this.deps.store, walletsDue ? this.deps.chains : undefined));
    return this.publish(ledger, walletsDue, before);
  }

  // ------------------------------------------------------------------ settling

  private due(id: string): boolean {
    return (this.retry.get(id)?.at ?? 0) <= this.now();
  }
  private later(id: string): void {
    const tries = (this.retry.get(id)?.tries ?? 0) + 1;
    this.retry.set(id, { at: this.now() + Math.min(PROOF_RETRY_CAP_MS, PROOF_RETRY_MS * 2 ** (tries - 1)), tries });
  }

  private async settleProven(): Promise<void> {
    const rows = this.deps.store.db
      .prepare("SELECT id FROM executions WHERE status IN ('failed', 'skipped', 'cancelled') AND txs LIKE '%\"state\":\"expired\"%'")
      .all() as { id: string }[];
    const inFlight = this.deps.store.executionsByStatus(["signed", "submitted"]).filter((e) => !e.txs.some(isOpen));
    for (const id of [...rows.map((r) => r.id), ...inFlight.map((e) => e.id)]) {
      const e = this.deps.store.getExecution(id);
      if (!e || !this.due(id) || this.now() - lastSentAt(e) < SETTLE_AFTER_MS) continue;
      const wallet = this.deps.store.getWallet(e.walletId);
      if (!wallet || !this.deps.chains.enabled(e.chain)) continue;
      try {
        // In the wallet's turn: no step of the executor runs on it meanwhile. Busy now: the next pass looks again.
        const settled = await this.deps.executor.exclusive(e.walletId, () => this.settle(e.id, wallet));
        if (settled === false) this.later(id);
      } catch (err) {
        this.later(id);
        this.skipped(id, err);
      }
    }
    for (const op of listBridgeOps(this.deps.store, { states: ["RECOVERY_REQUIRED"], limit: 1_000 })) {
      // A transfer whose deposit or burn seemed to expire: once the chain knows what became of it, the bridge reads it again itself.
      const tx = op.sourceTxs.find((t) => t.label !== "approve" && isOpen(t));
      const wallet = this.deps.store.getWallet(op.sourceWalletId);
      if (op.resumeState !== "SOURCE_SUBMITTED" || !tx?.sentAt || !wallet || !this.due(op.id)) continue;
      try {
        const driver = this.deps.chains.get(op.sourceChain);
        const { state } = await driver.getTxStatus(tx.signed);
        const known = state === "confirmed" || state === "failed" || (state === "expired" && (await neverLanded(this.deps.store, driver, wallet, tx.signed)));
        if (known) this.deps.bridge.resume(op.id, "the engine");
        else this.later(op.id);
      } catch (err) {
        this.later(op.id);
        this.skipped(op.id, err);
      }
    }
  }

  private skipped(id: string, err: unknown): void {
    this.deps.bus.log("info", "books.check", `${id} could not be looked into, tried again later: ${errorMessage(err)}`);
  }

  /** Whether the operation is settled, or on its way to be; false: the chain proves nothing yet. */
  private async settle(id: string, wallet: WalletRow): Promise<boolean> {
    const { store, bus } = this.deps;
    const e = store.getExecution(id);
    if (!e) return true;
    if (e.status === "signed" || e.status === "submitted") {
      // An older engine could stop between two writes: nothing is in flight, so there is nothing to wait for.
      if (e.txs.some(isOpen)) return true;
      this.end(e, [e.status], e.txs, "Nothing of it is in flight");
      return true;
    }
    if (!ENDED.some((s) => s === e.status) || store.hasReturnedCredit(id)) return true;
    const unknown = e.txs.filter((t) => t.state === "expired" && !t.neverLanded && movesMoney(e, t));
    if (unknown.length === 0) return true;
    const claims = isPotFunded(e) || committedOf(e) !== null || committedFeeOf(e) !== null;
    if (!claims && this.now() - lastSentAt(e) > NO_POT_WINDOW_MS) return true;
    const driver = this.deps.chains.get(e.chain);
    let proven = 0;
    for (const t of unknown) {
      const status = await driver.getTxStatus(t.signed);
      if (status.state === "confirmed" || status.state === "failed") {
        const txs = e.txs.map((x) => (x === t ? { ...x, state: "submitted" as const, expiredChecks: undefined, lastExpiredCheckAt: undefined } : x));
        // At its last attempt: if the nodes change their mind again it ends as it was, and is never planned anew.
        const next = store.transitionExecution(id, [...ENDED], { status: "submitted", txs, attempts: MAX_ATTEMPTS, error: null, nextAttemptAt: 0 });
        if (next) {
          bus.publish({ type: "execution", execution: publicExecution(next) });
          bus.log("warn", "books.found", `${t.label} ${t.signed.hash} was given up on as expired, but it is on the chain: settling it`, {
            executionId: id,
            strategyId: e.strategyId,
            chain: e.chain,
            txHash: t.signed.hash,
          });
        }
        return true;
      }
      if (status.state === "expired" && (await neverLanded(store, driver, wallet, t.signed))) proven++;
    }
    if (proven < unknown.length) return false;
    const txs = e.txs.map((t) => (unknown.includes(t) ? { ...t, neverLanded: true as const } : t));
    this.end(e, [...ENDED], txs, null);
    return true;
  }

  /** Writes what was proven and gives the money back, in one transaction; settleUnspent returns it once, whoever asks. */
  private end(e: ExecutionRow, from: ExecutionRow["status"][], txs: TxRecord[], error: string | null): void {
    const { store, bus } = this.deps;
    const active = !ENDED.some((s) => s === e.status);
    const done = store.transaction(() => {
      const next = store.transitionExecution(e.id, from, { txs, ...(active ? { status: "failed" as const, error } : {}) });
      if (!next) return null;
      const { returned } = settleUnspent(store, next, "the chain shows that its transaction never landed");
      if (returned > 0n && e.strategyId) releaseClosedPot(store, e.strategyId);
      return { next, returned };
    });
    if (!done) return;
    bus.publish({ type: "execution", execution: publicExecution(done.next) });
    if (done.returned > 0n)
      bus.log("warn", "books.returned", `${e.kind} ${e.id}: its transaction never landed, ${done.returned} of ${e.assetIn} is back`, {
        executionId: e.id,
        strategyId: e.strategyId,
        asset: e.assetIn,
        amount: done.returned.toString(),
      });
  }

  // ------------------------------------------------------------------ reporting

  private coin(chain: ChainKey, asset: string): { symbol: string | null; decimals: number | null } {
    if (asset === NATIVE) return { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals };
    const t = this.deps.store.getToken(chain, asset);
    return { symbol: t?.symbol ?? null, decimals: t?.decimals ?? null };
  }

  /** The lane's chain an asset of the ledger is on; the strategy's own when no lane knows it. */
  private chainOf(s: { strategyId: string; chain: ChainKey; walletId: string }, asset: string): ChainKey {
    const lanes = this.deps.store.lanesOf({ id: s.strategyId, chain: s.chain, walletId: s.walletId });
    return [s.chain, ...lanes.map((l) => l.chain)].find((c) => asset === NATIVE || this.deps.store.getToken(c, asset)) ?? s.chain;
  }

  private mismatchesOf(r: ReconciliationReport): BooksMismatch[] {
    const out: BooksMismatch[] = [];
    for (const s of r.strategies) {
      for (const a of s.assets) {
        const chain = this.chainOf(s, a.asset);
        const base = { strategyId: s.strategyId, strategyName: s.name, walletId: null, chain, asset: a.asset, ...this.coin(chain, a.asset) };
        if (a.unexplained !== "0") out.push({ kind: "unexplained", ...base, amount: a.unexplained, executionIds: [] });
        if (a.orphaned !== "0")
          out.push({
            kind: "orphaned",
            ...base,
            amount: a.orphaned,
            executionIds: s.orphans.filter((o) => o.asset === a.asset && o.kind !== "withdraw").map((o) => o.executionId),
          });
      }
      // A withdrawal that sent nothing and gave nothing back is listed with the strategy it took from, outside the ledger's own terms.
      for (const o of s.orphans.filter((x) => x.kind === "withdraw"))
        out.push({
          kind: "orphaned",
          strategyId: s.strategyId,
          strategyName: s.name,
          walletId: null,
          chain: s.chain,
          asset: o.asset,
          ...this.coin(s.chain, o.asset),
          amount: o.orphaned,
          executionIds: [o.executionId],
        });
    }
    for (const w of r.wallets) {
      if (w.shortfall === null || w.shortfall === "0") continue;
      // The chain's coin pays the network fees, so a pot of it runs a little ahead of the wallet until its next buy.
      const reserve = BigInt(this.deps.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
      if (w.asset === NATIVE && BigInt(w.shortfall) <= reserve) continue;
      out.push({
        kind: "shortfall",
        strategyId: null,
        strategyName: null,
        walletId: w.walletId,
        chain: w.chain,
        asset: w.asset,
        ...this.coin(w.chain, w.asset),
        amount: w.shortfall,
        executionIds: [],
      });
    }
    return out;
  }

  private publish(ledger: ReconciliationReport, walletsRead: boolean, before: Stored | null): BooksReport {
    const { store, bus } = this.deps;
    const known = before?.report.mismatches.filter((m) => m.kind === "shortfall") ?? [];
    const unread = new Set(ledger.wallets.filter((w) => w.error !== null).map((w) => `shortfall:${w.walletId}:${w.asset}`));
    const seen = this.mismatchesOf(ledger);
    // A shortfall counts from its second sighting in a row; one that could not be read this time stays as it was.
    const sighted = new Set([...known.map(mismatchKey), ...(before?.suspected ?? [])]);
    const suspected = walletsRead ? seen.filter((m) => m.kind === "shortfall" && !sighted.has(mismatchKey(m))) : [];
    const mismatches = [...seen.filter((m) => !suspected.includes(m)), ...known.filter((m) => !walletsRead || unread.has(mismatchKey(m)))];
    const now = this.now();
    const { vault, cantSign } = this.deps;
    const stuck = stuckOperations(store, now, {
      vaultUnlocked: vault.unlocked,
      ...(cantSign ? { held: { since: vault.lockedSince, on: cantSign } } : {}),
      scans: this.deps.scans?.() ?? [],
    });
    const at = new Date(now).toISOString();
    const report: BooksReport = {
      checkedAt: at,
      walletsCheckedAt: walletsRead ? at : (before?.report.walletsCheckedAt ?? null),
      agree: mismatches.length === 0,
      mismatches,
      stuck,
      unbacked: ledger.strategies.flatMap((s) =>
        s.assets
          .filter((a) => a.unbacked !== "0")
          .map((a) => ({ strategyId: s.strategyId, strategyName: s.name, chain: this.chainOf(s, a.asset), asset: a.asset, amount: a.unbacked })),
      ),
    };
    const keys = new Set([...mismatches.map(mismatchKey), ...stuck.map(stuckKey)]);
    const wasOpen = new Set(before?.open ?? []);
    const told = Object.fromEntries(Object.entries(before?.told ?? {}).filter(([k, t]) => now - t < RETELL_MS || wasOpen.has(k)));
    const news = new Set([...keys].filter((k) => !wasOpen.has(k) && now - (told[k] ?? 0) >= RETELL_MS));
    for (const k of news) told[k] = now;
    const open = [...keys].filter((k) => wasOpen.has(k) || news.has(k));
    // Stored before anything is said: a restart in between repeats nothing.
    store.setKv(KEY, { report, open, told, suspected: suspected.map(mismatchKey) } satisfies Stored);

    const newMismatches = mismatches.filter((m) => news.has(mismatchKey(m)));
    if (newMismatches.length > 0)
      bus.log("error", "books.mismatch", `The books don't agree: ${newMismatches.map(describe).join("; ")}`, { mismatches: newMismatches });
    else if (report.agree && before?.report.mismatches.some((m) => wasOpen.has(mismatchKey(m)))) bus.log("info", "books.agree", "The books agree again", null);
    const newStuck = stuck.filter((s) => news.has(stuckKey(s)) && !TOLD_BY_ITSELF.has(s.reason));
    if (newStuck.length > 0) {
      bus.log(
        "warn",
        "operation.stuck",
        `${newStuck.length} operation${newStuck.length === 1 ? "" : "s"} need${newStuck.length === 1 ? "s" : ""} attention: ${newStuck.map((s) => `${s.kind} ${s.id} (${s.reason})`).join("; ")}`.slice(
          0,
          1_000,
        ),
        {
          stuck: newStuck,
        },
      );
    }
    return report;
  }
}

const isOpen = (t: { state: string }) => t.state === "signed" || t.state === "submitted";

function describe(m: BooksMismatch): string {
  const amount = m.decimals === null ? m.amount : formatUnits(BigInt(m.amount), m.decimals);
  return `${m.strategyName ?? `wallet ${m.walletId}`}: ${amount} ${m.symbol ?? m.asset} ${m.kind}`;
}
