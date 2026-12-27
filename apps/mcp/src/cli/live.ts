import {
  ActivityFeedPage,
  ActivityTrace,
  batchProgress,
  BatchWaitReason,
  BRIDGE_TERMINAL,
  BRIDGE_WAITING_FOR_OWNER,
  ChainKey,
  CHAINS,
  Execution,
  ExecutionStatus,
  formatUnits,
  Strategy,
  TERMINAL_STATUSES,
  type ActivityFeedItem,
  type ActivityMove,
  type BatchSummary,
  type Deposit,
} from "@diversify/shared";
import { z } from "zod";
import { DiversifyApiError, type DiversifyClient } from "../client.ts";
import { safeText, usd } from "../format.ts";
import { createAssetResolver, type AssetResolver } from "../toolkit.ts";
import { usageError } from "./exit.ts";

/**
 * What the engine is doing right now, step by step: the model behind `diversify watch`, `--wait` and the interactive /watch
 * (docs/design/cli.md, "Watching"). The engine's activity feed and trace say how things are; its event stream only says when to look
 * again, so a missed event costs a second, never the truth.
 */

/** The steps of one transaction, in the order the executor takes them. */
export const STEPS = ["quote", "check", "sign", "send", "confirm"] as const;

/** How many of STEPS are behind. Null: it stopped, or is held, and the steps say nothing. */
export function stepsDone(status: ExecutionStatus): number | null {
  const at = (["pending", "quoted", "simulated", "signed", "submitted", "confirmed"] as ExecutionStatus[]).indexOf(status);
  return at < 0 ? null : at;
}

export const LiveLeg = z.object({
  executionId: z.string(),
  kind: z.string(),
  /** What is bought (or sent, for a transfer): address and symbol. A symbol is somebody else's text. */
  token: z.string().nullable(),
  symbol: z.string().nullable(),
  status: ExecutionStatus,
  usdValue: z.number().nullable(),
  /** What arrived, in whole units; `atLeast` when only the guaranteed minimum is known. */
  amountOut: z.string().nullable(),
  atLeast: z.boolean(),
  txHash: z.string().nullable(),
  feeUsd: z.number().nullable(),
  error: z.string().nullable(),
  dvfCode: z.string().nullable(),
});
export type LiveLeg = z.infer<typeof LiveLeg>;

/**
 * going: a step is under way. waiting: nothing happens until something else does (`wait` says what). done, partial, failed, stopped: over.
 */
export const LiveState = z.enum(["going", "waiting", "done", "partial", "failed", "stopped"]);
export type LiveState = z.infer<typeof LiveState>;

/** One line of `diversify watch --jsonl`: a whole thing the engine does, as it is now. */
export const LiveItem = z.object({
  type: z.enum(["batch", "transaction", "move", "deposit"]),
  id: z.string(),
  title: z.string(),
  strategyId: z.string().nullable(),
  chain: ChainKey,
  mode: z.enum(["paper", "live"]),
  state: LiveState,
  usdValue: z.number().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  bought: z.number().int().nullable(),
  total: z.number().int().nullable(),
  wait: z.object({ reason: z.union([BatchWaitReason, z.literal("owner")]), until: z.string().nullable(), token: z.string().nullable() }).nullable(),
  error: z.string().nullable(),
  legs: z.array(LiveLeg),
});
export type LiveItem = z.infer<typeof LiveItem>;

export const isOver = (i: Pick<LiveItem, "state">): boolean => !["going", "waiting"].includes(i.state);

/** What to follow: a strategy, or operations by their ids. Null fields do not narrow. */
export interface Target {
  strategyId?: string | undefined;
  /** Ids of batches, transactions, moves, or of transfers sent together. */
  ids?: readonly string[] | undefined;
  /** Only batches bought with this deposit's money. */
  depositId?: string | undefined;
}

/** Whether whoever follows `target` hears of this from there. */
export const covers = (t: Target, of: { ids: readonly string[]; strategyId: string | null }): boolean =>
  t.ids ? of.ids.some((id) => t.ids!.includes(id)) : t.strategyId ? of.strategyId === t.strategyId : t.depositId === undefined;

const Feed = ActivityFeedPage;
const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("state") }),
  z.object({ type: z.literal("execution"), execution: Execution.pick({ id: true, status: true, error: true, txHash: true }) }),
  z.object({ type: z.enum(["deposit", "move"]) }),
]);

const HEALTH: Record<string, LiveState> = { completed: "done", in_progress: "going", partial: "partial", failed: "failed", stopped: "stopped" };
const BUSY: ReadonlySet<string> = new Set(["buying", "confirming", "delivering"]);
const FEED = 50;
/** As much as the feed gives at once: asked for only when something is missing among the newest. */
const WHOLE_FEED = 500;
const KEPT = 300;
const plain = (s: string | null, max = 200): string | null => (s === null ? null : safeText(s.replace(/[«»]/g, ""), max));

function legOf(e: Execution, info: { symbol: string; decimals: number } | null): LiveLeg {
  const out = e.actualOut !== null && e.assetOut !== null && info ? formatUnits(BigInt(e.actualOut), info.decimals, 6) : null;
  return {
    executionId: e.id,
    kind: e.kind,
    token: e.assetOut ?? e.assetIn,
    symbol: plain(info?.symbol ?? null, 24),
    status: e.status,
    usdValue: e.usdValue,
    amountOut: out,
    atLeast: e.outMeasured === false,
    txHash: e.txHash,
    feeUsd: e.feeUsd,
    error: plain(e.error),
    dvfCode: e.dvfCode ?? null,
  };
}

const KINDS: Record<string, string> = {
  manual_buy: "Buy",
  auto_buy: "Buy",
  withdraw: "Send",
  forward: "Send on",
  gas_topup: "Gas top-up",
  close_accounts: "Close token accounts",
};

export class Live {
  readonly #api: DiversifyClient;
  readonly #resolve: AssetResolver;
  #target: Target;
  /** Ids to follow that were not looked up yet: one can be a buy's, and only its trace says which batch that is. */
  #sought: readonly string[];
  readonly #on: { change?: (item: LiveItem) => void; over?: (item: LiveItem) => void; settled?: () => void };
  readonly #items = new Map<string, LiveItem>();
  /** Over before we looked, or already told: not news. */
  readonly #told = new Set<string>();
  /** Somebody else's: what went on already when the thing we follow was started. */
  readonly #others = new Set<string>();
  /** Where the first reading's page ended: what is over and older than that is history, not news, when it comes into sight. */
  #floor: string | null = null;
  #resting = false;
  readonly #since = new Map<string, { status: string; at: number }>();
  /** What the stream said last of a transaction, and when: a reading that began before that is older than it. */
  readonly #heard = new Map<string, { at: number; step: Pick<LiveLeg, "status" | "error" | "txHash"> }>();
  #readingSince = 0;
  #ready = false;
  #reading: Promise<void> | null = null;
  #again = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #stopped = false;
  /** Why the engine could not be read last time; null while it answers. */
  problem: unknown = null;
  /** The newest thing that was over before we came, for an empty screen. */
  last: LiveItem | null = null;
  /** Things that appeared or were found going since the start. */
  seen = 0;

  constructor(api: DiversifyClient, target: Target, on: { change?: (item: LiveItem) => void; over?: (item: LiveItem) => void; settled?: () => void } = {}) {
    this.#api = api;
    this.#resolve = createAssetResolver(api);
    this.#target = target;
    this.#sought = target.ids ?? [];
    this.#on = on;
  }

  get going(): LiveItem[] {
    return [...this.#items.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  /** Since when a transaction is at the step it is at, by this computer's clock. */
  since = (executionId: string): number | null => this.#since.get(executionId)?.at ?? null;

  /** A message of the stream: shown at once where it can be, and the reason to look again. */
  event(raw: unknown): void {
    const e = Event.safeParse(raw);
    if (!e.success) return;
    if (e.data.type === "execution") {
      const { id, status, error, txHash } = e.data.execution;
      const step = { status, error: plain(error), txHash };
      this.#heard.delete(id);
      this.#heard.set(id, { at: performance.now(), step });
      if (this.#heard.size > KEPT) this.#heard.delete(this.#heard.keys().next().value!);
      for (const item of this.#items.values()) {
        const leg = item.legs.find((l) => l.executionId === id);
        if (!leg || leg.status === status) continue;
        Object.assign(leg, step);
        if (item.bought !== null) item.bought = item.legs.filter((l) => l.kind.endsWith("buy") && l.status === "confirmed").length;
        this.#mark(leg);
        this.#on.change?.(item);
      }
    }
    // A reading under way may have asked before this happened.
    if (this.#reading) this.#again = true;
    else this.look(120);
  }

  /** Sets aside all that goes on now: what is begun next is told from it. No reading by itself until `begin`. */
  setAside(): void {
    for (const key of this.#items.keys()) this.#others.add(key);
    this.#items.clear();
    this.#resting = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  /** From here on what is new is ours, as far as `target` narrows it. */
  begin(target?: Target): void {
    this.#resting = false;
    if (!target) return;
    this.#target = target;
    this.#sought = target.ids ?? [];
  }

  /** Reads soon; many calls make one reading. */
  look(ms: number): void {
    if (this.#stopped || this.#resting) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.read(), ms);
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  /** Reads how things are now. Never throws: `problem` says what went wrong, and it is tried again. */
  async read(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = this.#readOnce()
      .then(
        () => {
          this.problem = null;
        },
        (error: unknown) => {
          this.problem = error;
        },
      )
      .finally(() => {
        this.#reading = null;
        // Waits end and prices move without an event: looked at again by itself, seldom while nothing goes on.
        this.look(this.#again ? 50 : this.going.some((i) => i.state === "going") ? 3_000 : 15_000);
        this.#again = false;
      });
    await this.#reading;
    this.#on.settled?.();
  }

  /** The newest operations of the feed that are ours. */
  async #feed(limit: number): Promise<ActivityFeedItem[]> {
    const { strategyId } = this.#target;
    const query = new URLSearchParams({ limit: String(limit), ...(strategyId && { strategyId }) });
    const { items } = await this.#api.get(`/api/activity/feed?${query}`, Feed);
    if (!this.#ready) this.#floor = items.at(-1)?.at ?? null;
    return items.filter((i) => this.#mine(i));
  }

  /** The first look takes the whole feed; later ones only what is followed already: the rest was there before us. */
  async #furtherDown(newest: ActivityFeedItem[], found: ReadonlySet<string>): Promise<ActivityFeedItem[]> {
    const first = !this.#ready;
    const whole = await this.#feed(WHOLE_FEED);
    return first ? whole : [...newest, ...whole.filter((i) => !found.has(keyOf(i)) && this.#items.has(keyOf(i)))];
  }

  /** Nothing to tell: somebody else's, told already, or over before we came and in sight only now because something newer left the page. */
  #isKnown(item: ActivityFeedItem): boolean {
    const key = keyOf(item);
    if (this.#others.has(key)) return true;
    if (this.#told.has(key)) {
      // Over, and started again: a buy the owner retried.
      if (overAlready(item)) return true;
      this.#told.delete(key);
    }
    if (!this.#ready || this.#floor === null || this.#target.ids) return false;
    return item.at < this.#floor && !this.#items.has(key) && overAlready(item);
  }

  async #readOnce(): Promise<void> {
    this.#readingSince = performance.now();
    let wanted = await this.#feed(FEED);
    const found = new Set(wanted.map(keyOf));
    // A batch can be read by its id; a single transaction or a move is only in the feed, further down.
    const lost = () => [...this.#items.keys()].filter((key) => !key.startsWith("batch:") && !found.has(key));
    if (lost().length > 0 || (!this.#ready && this.#target.ids && wanted.length === 0)) {
      wanted = await this.#furtherDown(wanted, found);
      for (const item of wanted) found.add(keyOf(item));
    }
    const now: LiveItem[] = [];
    for (const item of wanted) {
      const key = keyOf(item);
      if (this.#isKnown(item)) continue;
      if (overAlready(item) && !this.#ready && !this.#target.ids) {
        this.#told.add(key);
        if (!this.last && item.kind === "batch") this.last = await this.#batch(item.batch.id, item.batch);
        continue;
      }
      const read = await this.#item(item);
      if (read) now.push(read);
      else this.#others.add(key);
    }
    // Asked for by its id, or going since long ago: no longer among the newest, still followed to its end.
    const sought = this.#sought;
    const older = [...this.#items.keys(), ...sought.map((id) => `batch:${id}`)].filter(
      (key) => key.startsWith("batch:") && !found.has(key) && !this.#told.has(key),
    );
    for (const key of lost()) {
      const item = this.#items.get(key)!;
      now.push({
        ...item,
        state: "stopped",
        finishedAt: new Date().toISOString(),
        wait: null,
        error: "The engine lists it no longer: it was declined or cancelled.",
      });
    }
    for (const key of older) {
      const item = await this.#batchIfListed(key.slice(6));
      // An id can be a transaction's: its batch may be here already, or over and told.
      if (item && !now.some((x) => x.type === "batch" && x.id === item.id) && !this.#told.has(`batch:${item.id}`)) now.push(item);
    }
    this.#ready = true;
    // Not those of a target that was set while this was read.
    if (this.#sought === sought) this.#sought = [];
    for (const item of now) this.#put(item);
  }

  async #batchIfListed(id: string): Promise<LiveItem | null> {
    try {
      return await this.#batch(id, null);
    } catch (error) {
      if (error instanceof DiversifyApiError && error.status === 404) return null;
      throw error;
    }
  }

  #put(item: LiveItem): void {
    const key = `${item.type}:${item.id}`;
    const before = this.#items.get(key);
    if (!before) this.seen++;
    if (!isOver(item)) {
      for (const leg of item.legs) {
        const heard = this.#heard.get(leg.executionId);
        if (heard && heard.at >= this.#readingSince) Object.assign(leg, heard.step);
      }
    }
    for (const leg of item.legs) this.#mark(leg);
    if (isOver(item)) {
      for (const leg of item.legs) this.#since.delete(leg.executionId);
      this.#items.delete(key);
      this.#told.add(key);
      if (this.#told.size > KEPT) this.#told.delete(this.#told.values().next().value!);
      this.last = item;
      this.#on.change?.(item);
      this.#on.over?.(item);
      return;
    }
    this.#items.set(key, item);
    if (JSON.stringify(before) !== JSON.stringify(item)) this.#on.change?.(item);
  }

  #mark(leg: LiveLeg): void {
    if (this.#since.get(leg.executionId)?.status !== leg.status) this.#since.set(leg.executionId, { status: leg.status, at: Date.now() });
  }

  #mine(i: ActivityFeedItem): boolean {
    const { ids, strategyId } = this.#target;
    // Money a strategy moves between its own chains is no deposit (Deposit.lane); one the chain has not confirmed has not arrived.
    if (i.kind === "deposit" && (i.deposit.lane || i.deposit.status !== "confirmed")) return false;
    if (!ids) return true;
    // Money arriving belongs to nobody's id; a strategy's own is in its batch.
    if (i.kind === "deposit") return ids.includes(i.deposit.id);
    if (i.kind === "batch") return ids.includes(i.batch.id) || (strategyId !== undefined && i.batch.strategyId === strategyId);
    if (i.kind === "move") return ids.includes(i.move.op.id);
    return [i.execution.id, i.execution.groupId, i.execution.parentId].some((id) => id && ids.includes(id));
  }

  async #item(i: ActivityFeedItem): Promise<LiveItem | null> {
    if (i.kind === "batch") return this.#batch(i.batch.id, i.batch);
    if (i.kind === "deposit") return depositItem(i.deposit);
    if (i.kind === "move") return moveItem(i.move);
    const e = i.execution;
    const asset = e.assetOut ?? e.assetIn;
    const lookup = await this.#resolve([{ chain: e.chain, asset }]);
    const leg = legOf(e, lookup(e.chain, asset));
    const wait = waitOf(e);
    return {
      type: "transaction",
      id: e.id,
      title: `${KINDS[e.kind] ?? "Transaction"}${leg.symbol ? ` ${leg.symbol}` : ""}`,
      strategyId: e.strategyId,
      chain: e.chain,
      mode: e.mode,
      state:
        e.status === "confirmed" ? "done" : e.status === "failed" ? "failed" : TERMINAL_STATUSES.includes(e.status) ? "stopped" : wait ? "waiting" : "going",
      usdValue: e.usdValue,
      startedAt: e.createdAt,
      finishedAt: TERMINAL_STATUSES.includes(e.status) ? e.updatedAt : null,
      bought: null,
      total: null,
      wait,
      error: leg.error,
      legs: [leg],
    };
  }

  /** Null: not bought with the deposit that is followed. */
  async #batch(id: string, summary: BatchSummary | null): Promise<LiveItem | null> {
    const t = await this.#api.get(`/api/activity/trace/${encodeURIComponent(id)}`, ActivityTrace);
    const { depositId } = this.#target;
    if (depositId && !t.sources.some((s) => s.deposit?.id === depositId)) return null;
    const own = t.legs.map((l) => l.execution);
    const forwards = t.legs.flatMap((l) => (l.delivery.execution ? [l.delivery.execution] : []));
    const { chain } = t.batch;
    const lookup = await this.#resolve(own.flatMap((e) => (e.assetOut ? [{ chain, asset: e.assetOut }] : [])));
    const progress = summary?.progress ?? batchProgress({ createdAt: t.batch.createdAt, legs: own, forwards });
    // What was read a moment later wins: the feed may still say "going" for what the trace has as over.
    const health = HEALTH[t.health]!;
    let wait: LiveItem["wait"] = health === "going" || progress.wait?.reason === "liquidity_slice" ? progress.wait : null;
    // Only the feed knows when a step is tried next. Without it (an old batch) the steps' own words say whether they wait.
    if (!summary?.progress && wait && BUSY.has(wait.reason)) {
      const open = [...own, ...forwards].filter((e) => !TERMINAL_STATUSES.includes(e.status));
      const waits = open.map(waitOf);
      if (waits.length > 0 && waits.every((w) => w !== null)) wait = waits[0]!;
    }
    return {
      type: "batch",
      id: t.batch.id,
      title: plain(t.batch.strategyName, 60) || "Strategy",
      strategyId: t.batch.strategyId,
      chain,
      mode: own[0]?.mode ?? (t.batch.simulated ? "paper" : "live"),
      state: health === "going" && wait && !BUSY.has(wait.reason) ? "waiting" : health,
      usdValue: t.batch.totalUsd,
      startedAt: t.batch.createdAt,
      finishedAt:
        health === "going"
          ? null
          : (progress.finishedAt ??
            [...own, ...forwards]
              .map((e) => e.updatedAt)
              .sort()
              .at(-1) ??
            null),
      bought: own.filter((e) => e.kind !== "gas_topup" && e.status === "confirmed").length,
      total: own.filter((e) => e.kind !== "gas_topup").length,
      wait,
      error: plain(summary?.error ?? own.find((e) => e.error)?.error ?? null),
      legs: [
        ...own.map((e) => legOf(e, e.assetOut ? lookup(chain, e.assetOut) : null)),
        ...forwards.filter((e) => !TERMINAL_STATUSES.includes(e.status) || e.status === "failed").map((e) => legOf(e, lookup(chain, e.assetOut ?? e.assetIn))),
      ],
    };
  }
}

/** Why a transaction by itself stands still: the executor writes it on the row. Null: it is being worked on, or over. */
export function waitOf(e: Pick<Execution, "status" | "error" | "kind"> & Partial<Pick<Execution, "retry" | "errorCode">>): LiveItem["wait"] {
  if (e.status === "held") return { reason: "kill_switch", until: null, token: null };
  const until = e.retry?.nextAt ?? null;
  if (TERMINAL_STATUSES.includes(e.status) || !(/^Waiting for /.test(e.error ?? "") || (until && Date.parse(until) > Date.now()))) return null;
  // A time ahead makes batchProgress read the reason; the moment itself is shown only when the engine named it.
  const leg = { kind: e.kind, status: e.status, error: e.error, errorCode: e.errorCode ?? null, assetOut: null, updatedAt: "" };
  const { wait } = batchProgress({ createdAt: "", legs: [{ ...leg, retryAt: until ?? new Date(Date.now() + 60_000).toISOString() }] });
  return wait && !BUSY.has(wait.reason) ? { ...wait, until, token: null } : null;
}

const keyOf = (i: ActivityFeedItem): string =>
  i.kind === "batch"
    ? `batch:${i.batch.id}`
    : i.kind === "deposit"
      ? `deposit:${i.deposit.id}`
      : i.kind === "move"
        ? `move:${i.move.op.id}`
        : `transaction:${i.execution.id}`;

function overAlready(i: ActivityFeedItem): boolean {
  if (i.kind === "batch") return i.batch.health !== "in_progress";
  if (i.kind === "deposit") return true;
  if (i.kind === "move") return isOver(moveItem(i.move));
  return TERMINAL_STATUSES.includes(i.execution.status);
}

function depositItem(d: Deposit): LiveItem {
  const symbol = plain(d.symbol, 24);
  const amount = d.decimals === null ? null : formatUnits(BigInt(d.amount), d.decimals, 6);
  return {
    type: "deposit",
    id: d.id,
    title: `Deposit${amount && symbol ? ` ${amount} ${symbol}` : ""}`,
    strategyId: null,
    chain: d.chain,
    mode: d.simulated || CHAINS[d.chain].testnet ? "paper" : "live",
    // The deposit itself is there; what a strategy does with it is a batch of its own.
    state: "done",
    usdValue: d.usdValue,
    startedAt: d.detectedAt,
    finishedAt: d.detectedAt,
    bought: null,
    total: null,
    wait: null,
    error: null,
    legs: [],
  };
}

function moveItem(m: ActivityMove): LiveItem {
  const { op } = m;
  const ended = m.outcome !== null || BRIDGE_TERMINAL.includes(op.state);
  const owner = BRIDGE_WAITING_FOR_OWNER.includes(op.state);
  return {
    type: "move",
    id: op.id,
    title: `Move from ${op.sourceChain} to ${op.destChain}`,
    strategyId: op.strategyId ?? null,
    chain: op.sourceChain,
    mode: op.mode ?? (CHAINS[op.sourceChain].testnet ? "paper" : "live"),
    state: !ended ? (owner ? "waiting" : "going") : m.outcome === "arrived" || op.state === "DELIVERED" ? "done" : "failed",
    usdValue: null,
    startedAt: op.createdAt,
    finishedAt: ended ? op.updatedAt : null,
    bought: null,
    total: null,
    wait: owner && !ended ? { reason: "owner", until: null, token: null } : null,
    error: plain(op.error ?? (owner ? op.note : null)),
    legs: [],
  };
}

/** `watch <what>`: a strategy by id or exact name, or an operation by its id. */
export async function targetOf(api: DiversifyClient, what: string): Promise<Target> {
  const strategies = await api.get("/api/strategies", z.array(Strategy.pick({ id: true, name: true })));
  const byName = strategies.filter((s) => s.id === what || s.name.toLowerCase() === what.toLowerCase());
  if (byName.length === 1) return { strategyId: byName[0]!.id };
  if (byName.length > 1) throw usageError("Several strategies have this name.", `Use an id: ${byName.map((s) => s.id).join(", ")}`);
  try {
    // A buy, or the transfer after it, is told as its batch.
    const { batch } = await api.get(`/api/activity/trace/${encodeURIComponent(what)}`, ActivityTrace);
    return { ids: [batch.id] };
  } catch (error) {
    if (!(error instanceof DiversifyApiError) || error.status !== 404) throw error;
    const { items } = await api.get(`/api/activity/feed?limit=500`, Feed);
    const known = items.some((i) =>
      i.kind === "execution" ? [i.execution.id, i.execution.groupId].includes(what) : i.kind === "move" ? i.move.op.id === what : false,
    );
    if (known) return { ids: [what] };
    throw usageError("No strategy, batch or transaction like that.", "list-strategies and list-executions show their ids.");
  }
}

/** "in 5 min"; null when the moment is unknown or over. */
export function inTime(until: string | null, now = Date.now()): string | null {
  const s = until === null ? 0 : Math.round((Date.parse(until) - now) / 1000);
  if (!(s > 0)) return null;
  return s < 90 ? `in ${s}s` : s < 5_400 ? `in ${Math.round(s / 60)} min` : s < 172_800 ? `in ${Math.round(s / 3600)} h` : `in ${Math.round(s / 86_400)} days`;
}

const WAITS: Record<NonNullable<LiveItem["wait"]>["reason"], string> = {
  buying: "buying",
  confirming: "waiting for the network to confirm",
  delivering: "sending on to your address",
  rate_limit: "a provider limits requests, goes on",
  network: "the network does not answer, tries again",
  retry: "that try failed, tries again",
  market_closed: "waits for the US market",
  gas: "needs the network's coin for fees",
  vault: "the vault is locked",
  kill_switch: "buying is stopped",
  wallet_busy: "the wallet finishes another transaction first",
  liquidity_slice: "the rest is bought later, in a next slice",
  owner: "waits for you in the panel",
};
export const waitText = (w: NonNullable<LiveItem["wait"]>, now = Date.now()): string => {
  const when = inTime(w.until, now);
  return `${WAITS[w.reason]}${when ? ` ${when}` : ""}`;
};

const STEP_WORDS: Record<ExecutionStatus, string> = {
  pending: "getting a quote",
  quoted: "checking it",
  simulated: "signing",
  signed: "sending",
  submitted: "confirming",
  confirmed: "done",
  held: "on hold",
  failed: "failed",
  skipped: "skipped",
  cancelled: "cancelled",
};
export const stepWord = (leg: Pick<LiveLeg, "status" | "kind">): string =>
  leg.status === "pending" && !leg.kind.endsWith("buy") ? "preparing" : STEP_WORDS[leg.status];

export function duration(from: string, to: string | number): string {
  const s = Math.max(0, ((typeof to === "number" ? to : Date.parse(to)) - Date.parse(from)) / 1000);
  return s < 10 ? `${s.toFixed(1)}s` : s < 90 ? `${Math.round(s)}s` : s < 5_400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
}

export const received = (l: LiveLeg): string => (l.amountOut === null ? "" : `${l.atLeast ? "at least " : ""}${l.amountOut} ${l.symbol ?? ""}`.trim());

const ENDS: Record<LiveState, string> = { going: "goes on", waiting: "waits", done: "done", partial: "partly done", failed: "failed", stopped: "not done" };

/** What came of it, in one line. */
export function summaryLine(i: LiveItem): string {
  const test = i.mode === "paper" ? " (test)" : "";
  const worth = i.usdValue === null ? "" : `, ${usd(i.usdValue)}`;
  const count = i.total ? `, ${i.bought} of ${i.total} bought` : "";
  const took = i.finishedAt && i.type !== "deposit" ? `, ${duration(i.startedAt, i.finishedAt)}` : "";
  const why = i.wait ? `: ${waitText(i.wait)}` : i.error && i.state !== "done" ? `: ${i.error}` : "";
  return i.type === "deposit"
    ? `${i.title}${worth} on ${i.chain} arrived${test}`
    : `${i.title} on ${i.chain} ${ENDS[i.state]}${count}${worth}${took}${test}${why}`;
}

/** What changed, for a log: one line for each step taken. */
export function changeLines(before: LiveItem | undefined, now: LiveItem): string[] {
  const steps = now.legs.flatMap((l) => {
    const was = before?.legs.find((x) => x.executionId === l.executionId)?.status;
    if (was === l.status) return [];
    const got = received(l);
    return [
      `${now.title}: ${l.symbol ?? l.token ?? l.kind} ${stepWord(l)}${got && l.status === "confirmed" ? `, ${got}` : ""}${l.error && l.status !== "confirmed" ? `: ${l.error}` : ""}${l.txHash && was !== undefined && l.status === "confirmed" ? ` [tx ${l.txHash}]` : ""}`,
    ];
  });
  const waits = now.wait && now.state === "waiting" && now.wait.reason !== before?.wait?.reason ? [`${now.title}: ${waitText(now.wait)}`] : [];
  return [...steps, ...waits, ...(isOver(now) ? [summaryLine(now)] : [])];
}
