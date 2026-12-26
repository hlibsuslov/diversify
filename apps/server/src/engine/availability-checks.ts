import {
  LIQUIDITY_LADDER_USD,
  liquidityStep,
  NO_FILL_STATUSES,
  tradabilitySummary,
  type AvailabilityCheck,
  type AvailabilityDepth,
  type ChainKey,
  type LiquidityStep,
  type MeasureWait,
  type Tradability,
} from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { CLICK_AHEAD_MS, KEY_AHEAD_MS, measureCost, type MeasureBudget, providerOf, quickCost } from "./liquidity-budget.ts";
import { storedRecord, unanswered } from "./measurements.ts";
import { assessTradability, buysDue, orderMinimum, quickCheck } from "./tradability.ts";

/**
 * The checks a person starts by asking about one token (POST /api/tokens/:chain/:address/check): quoted now, ahead of the background queue
 * (liquidity-watch.ts) and never while a real buy is due (ADR 0007, clarified 2026-12-26).
 *
 * - One token has one check of a kind at a time: whoever asks meanwhile reads the same one. An answer a few minutes old is given again
 *   without a request.
 * - Each check spends the provider's budget like a look does. It may run ahead of the pace (CLICK_AHEAD_MS), never past the day's share.
 * - The owner goes first: checks API keys ask for wait behind theirs, and hold a part of the places and of the pace only.
 * - What runs is kept in memory: a restart ends it, and the token reads as it did before. Answers are in the database (measurements.ts).
 */

/** An answer this young is given again without asking a venue. */
export const FRESH_CHECK_MS = 5 * 60_000;
/** How long a check waits for buys or for the budget before it says so and ends. */
export const CHECK_WAIT_MS = 2 * 60_000;
/** Checks that quote at once: quick ones are two requests each, a full one is the whole ladder. */
export const CHECKS_AT_ONCE: Record<AvailabilityDepth, number> = { quick: 3, full: 1 };
/** Checks waiting or running, both kinds: a script with a read key can't pile up more. */
export const MAX_CHECKS = 20;
/** Of those, how many API keys may hold: the owner's clicks always find a place. */
export const MAX_KEY_CHECKS = 10;
/** How long an ended check says why it failed. */
const FAILED_KEPT_MS = 10 * 60_000;
const STEP_MS = 250;

/** Too many checks are waiting already. */
export class TooManyChecksError extends Error {
  constructor(max: number) {
    super(`${max} checks are already waiting`);
    this.name = "TooManyChecksError";
  }
}

interface Asked {
  chain: ChainKey;
  token: string;
  depth: AvailabilityDepth;
}
interface Job extends Asked {
  state: "waiting" | "running" | "failed";
  since: number;
  /** Why it ended without an answer; null: the venue gave none. */
  wait: MeasureWait | null;
  steps: LiquidityStep[];
  /** Only an API key asked for it. */
  byKey: boolean;
}

export interface AvailabilityChecksDeps {
  store: Store;
  chains: ChainRegistry;
  catalog: TokenCatalog;
  budget?: MeasureBudget;
}

const keyOf = (a: Asked) => `${a.depth}:${a.chain}:${a.token}`;

/** The stored answer is young enough to be given again. */
function fresh(record: Tradability | null, depth: AvailabilityDepth, now: number): boolean {
  if (!record) return false;
  const young = (at: string | undefined) => now - Date.parse(at ?? record.checkedAt) < FRESH_CHECK_MS;
  if (depth === "quick") {
    if (record.quick && young(record.quick.checkedAt)) return true;
    // The background queue, or a full check, has just filled a buy at least this large.
    const [smallest] = LIQUIDITY_LADDER_USD;
    return record.sizes.some((s) => s.usd === smallest && young(s.checkedAt) && (s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS"));
  }
  for (const usd of LIQUIDITY_LADDER_USD) {
    const s = record.sizes.find((x) => x.usd === usd);
    if (!s || unanswered(s) || !young(s.checkedAt)) return false;
    if (NO_FILL_STATUSES.has(s.status)) return true;
  }
  return true;
}

export class AvailabilityChecks {
  private readonly deps: AvailabilityChecksDeps;
  /** Waiting, running, and lately failed, in the order they were asked for. */
  private readonly jobs = new Map<string, Job>();

  constructor(deps: AvailabilityChecksDeps) {
    this.deps = deps;
  }

  /** The token's check as it stands; quotes nothing. `token` as the catalog spells it. */
  view(asked: Asked): AvailabilityCheck {
    const { chain, token, depth } = asked;
    const record = storedRecord(this.deps.store, chain, token);
    const job = this.jobs.get(keyOf(asked));
    const wait = job?.state === "failed" ? job.wait : job ? this.blocked(job) : null;
    return {
      chain,
      address: token,
      depth,
      state: job?.state ?? (fresh(record, depth, Date.now()) ? "done" : "idle"),
      wait: wait === "turn" ? null : wait,
      steps: job?.steps ?? [],
      availability: tradabilitySummary(record),
    };
  }

  /** Starts a check, joins the one that runs, or gives the answer of the last minutes. */
  start(asked: Asked, byKey = false): AvailabilityCheck {
    const now = Date.now();
    for (const [k, j] of this.jobs) if (j.state === "failed" && now - j.since > FAILED_KEPT_MS) this.jobs.delete(k);
    const key = keyOf(asked);
    const known = this.jobs.get(key);
    if (known && known.state !== "failed") {
      known.byKey &&= byKey;
      return this.view(asked);
    }
    this.jobs.delete(key);
    if (fresh(storedRecord(this.deps.store, asked.chain, asked.token), asked.depth, now)) return this.view(asked);
    if (byKey && this.active().filter((j) => j.byKey).length >= MAX_KEY_CHECKS) throw new TooManyChecksError(MAX_KEY_CHECKS);
    if (this.active().length >= MAX_CHECKS) throw new TooManyChecksError(MAX_CHECKS);
    const job: Job = { ...asked, state: "waiting", since: now, wait: null, steps: [], byKey };
    this.jobs.set(key, job);
    void this.run(job);
    return this.view(asked);
  }

  private active(): Job[] {
    return [...this.jobs.values()].filter((j) => j.state !== "failed");
  }

  private async run(job: Job): Promise<void> {
    let answered = false;
    try {
      if (!(await this.turn(job))) return;
      // After what a buy asks, before background measuring (chains/solana/jupiter-pace.ts).
      answered = await withRpcPriority(2, () => (job.depth === "quick" ? this.quick(job) : this.full(job)));
    } catch {
      // The chain or the catalog failed: like a venue that didn't answer, it says nothing about the token.
    }
    if (answered) this.jobs.delete(keyOf(job));
    else Object.assign(job, { state: "failed", since: Date.now() });
  }

  /** Waits until the check may quote, and marks it running at once: the next one counts it. False: it gave up, and the job says why. */
  private async turn(job: Job): Promise<boolean> {
    for (;;) {
      const wait = this.blocked(job);
      if (wait === null) {
        job.state = "running";
        return true;
      }
      const now = Date.now();
      // The day's share is spent until midnight: no use waiting. A turn behind other checks always comes: each of them ends.
      if (wait !== "turn" && (now - job.since >= CHECK_WAIT_MS || (wait.until !== null && Date.parse(wait.until) - now > CHECK_WAIT_MS))) {
        Object.assign(job, { state: "failed", since: now, wait });
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, STEP_MS).unref());
    }
  }

  /** What keeps the check from quoting now; "turn": only the checks asked for before it. */
  private blocked(job: Job): MeasureWait | "turn" | null {
    const { store, budget } = this.deps;
    if (job.state === "waiting") {
      const same = this.active().filter((j) => j.depth === job.depth);
      const running = same.filter((j) => j.state === "running").length;
      const waiting = same.filter((j) => j.state === "waiting");
      const next = waiting.find((j) => !j.byKey) ?? waiting[0];
      if (running >= CHECKS_AT_ONCE[job.depth] || next !== job) return "turn";
    }
    if (buysDue(store)) return { why: "buys", until: null };
    const provider = providerOf(job.chain);
    if (job.state === "running" || !provider || !budget) return null;
    const now = Date.now();
    const ms = budget.waitMs(provider, this.cost(job), now, { looked: true, aheadMs: job.byKey ? KEY_AHEAD_MS : CLICK_AHEAD_MS });
    return ms > 0 ? { why: "budget", until: new Date(now + ms).toISOString() } : null;
  }

  private cost(job: Job, sizes: number = LIQUIDITY_LADDER_USD.length): number {
    const token = this.deps.store.getToken(job.chain, job.token);
    if (job.depth === "quick") return quickCost(orderMinimum(this.deps.store, token) !== null);
    return measureCost(token?.assetClass === "stock", sizes);
  }

  private spend(job: Job, cost: number): void {
    const provider = providerOf(job.chain);
    if (provider) this.deps.budget?.spend(provider, cost, Date.now(), { click: true });
  }

  private quick(job: Job): Promise<boolean> {
    // Before it asks: the checks beside it count it.
    this.spend(job, this.cost(job));
    return quickCheck(this.deps, job);
  }

  private async full(job: Job): Promise<boolean> {
    try {
      const t = await assessTradability(this.deps, {
        chain: job.chain,
        token: job.token,
        sizesUsd: [...LIQUIDITY_LADDER_USD],
        stopAfterNoFill: true,
        onSize: (s) => {
          if (!unanswered(s)) job.steps.push(liquidityStep(s));
        },
      });
      return !t.sizes.some(unanswered);
    } finally {
      this.spend(job, this.cost(job, Math.max(1, job.steps.length)));
    }
  }
}
