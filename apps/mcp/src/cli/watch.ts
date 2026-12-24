import { DiversifyApiError, type ClientConfig, type DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";
import { type CliError, EXIT, jsonText, usageError } from "./exit.ts";
import { changeLines, isOver, Live, type LiveItem, type Target } from "./live.ts";
import type { Command } from "./owner-commands.ts";
import { listen } from "./stream.ts";

export const WATCH_HELP = `watch: follow buys, sends and moves step by step, as they happen

  diversify watch                   everything the engine does; in a terminal a live screen, Esc leaves it
  diversify watch <strategy|id>     one strategy (id or exact name), or one batch or transaction by its id

  --jsonl          one JSON object per change on stdout (type, id, state, wait, legs): for programs and agents
  --until-done     end once everything being followed is over: exit 0 all done, 1 something was not, 75 still going at the timeout
  --timeout <30s>  stop following after that long: 30s, 10m, 2h (10m with --until-done, else none)

Watching only reads. Leaving it stops nothing. A command that starts a buy or a send takes --wait to do the same for what it started.
`;

/** "30s", "10m", "2h", or seconds. */
export function parseDuration(text: string, option: string): number {
  const m = /^(\d{1,6})(s|m|h)?$/.exec(text);
  const ms = m ? Number(m[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[(m[2] ?? "s") as "s" | "m" | "h"] : 0;
  if (ms <= 0 || ms > 7 * 86_400_000) throw usageError(`${option} takes a time like 30s, 10m or 2h, up to 7 days.`);
  return ms;
}

export interface WatchOptions {
  what: string | null;
  jsonl: boolean;
  untilDone: boolean;
  timeout: number | null;
  help: boolean;
}

export function watchOptions(words: readonly string[]): WatchOptions {
  const o: WatchOptions = { what: null, jsonl: false, untilDone: false, timeout: null, help: false };
  for (let i = 0; i < words.length; i++) {
    const [option, inline] = words[i]!.split(/=(.*)/s) as [string, string | undefined];
    if (option === "--timeout") o.timeout = parseDuration(inline ?? words[++i] ?? "", "--timeout");
    else if (option.startsWith("-") && inline !== undefined) throw usageError(`${option} takes no value.`);
    // A stream has no one JSON value, so --json means the same here.
    else if (option === "--jsonl" || option === "--json") o.jsonl = true;
    else if (option === "--until-done") o.untilDone = true;
    else if (option === "--help" || option === "-h") o.help = true;
    else if (option.startsWith("-")) throw usageError(`Unknown option ${option} for watch.`, "diversify watch --help lists them.");
    else if (o.what !== null) throw usageError("watch takes one strategy or id.");
    else o.what = words[i]!;
  }
  return o;
}

/** Whether what was followed ended well, in the words of an exit code. */
export type Ending = "done" | "not_done" | "nothing" | "timeout" | "stopped";
export const exitOf = (e: Ending): number => (e === "not_done" ? EXIT.failed : e === "timeout" ? EXIT.retry : e === "stopped" ? EXIT.interrupted : EXIT.ok);

export interface Followed {
  ending: Ending;
  /** Everything that ended while it was followed. */
  over: LiveItem[];
}

/**
 * Follows a target until all of it is over, for good (`until: "stopped"`), or until the timeout. `start` runs once the state from before
 * is known, so that what it begins is told from what was there; `expect` waits a while for something to appear before saying "nothing".
 */
export async function followLive(o: {
  api: DiversifyClient;
  config: ClientConfig;
  fetch: typeof fetch;
  target: Target;
  until: "over" | "stopped";
  /** Whether what ended ended well; by default when all of it is done. */
  well?: (item: LiveItem) => boolean;
  expect?: boolean;
  timeout: number | null;
  signal?: AbortSignal | undefined;
  onLive?: (live: Live) => void;
  onChange?: (item: LiveItem) => void;
  onProblem?: (problem: unknown) => void;
  /** `mark`: called when the go-ahead is given, sets aside what others began meanwhile. May answer with a narrower target. */
  start?: (mark: () => Promise<void>) => Promise<Target | undefined>;
  /** The following begins: what `start` had to ask is over. */
  ready?: () => void;
  /** How long to wait for something to appear. */
  grace?: number;
}): Promise<Followed> {
  // By its id: a buy that failed and was retried counts as it ended last.
  const over = new Map<string, LiveItem>();
  const well = o.well ?? ((i: LiveItem) => i.state === "done");
  const stop = new AbortController();
  const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal;
  let end!: (e: Ending) => void;
  let fail!: (problem: unknown) => void;
  const ended = new Promise<Ending>((r, no) => {
    end = r;
    fail = no;
  });
  // Nobody waits for it yet when the first reading fails.
  ended.catch(() => {});
  let started = o.start === undefined;
  let deadline = Number.POSITIVE_INFINITY;
  let told = false;
  const check = () => {
    if (live.problem) {
      // A sign-in that ended does not come back by itself.
      if (live.problem instanceof DiversifyApiError && [401, 403].includes(live.problem.status ?? 0)) return fail(live.problem);
      if (!told) o.onProblem?.(live.problem);
      told = true;
      return;
    }
    told = false;
    if (o.until === "stopped" || !started || live.going.length > 0) return;
    if (over.size > 0) end([...over.values()].every(well) ? "done" : "not_done");
    else if (!o.expect || Date.now() >= deadline) end("nothing");
  };
  const live: Live = new Live(o.api, o.target, {
    // Before the start all that moves is somebody else's.
    change: (item) => {
      if (started) o.onChange?.(item);
    },
    over: (item) => {
      if (started && o.until === "over" && item.type !== "deposit") over.set(`${item.type}:${item.id}`, item);
    },
    settled: check,
  });
  o.onLive?.(live);
  // The first reading is waited for: a wrong key or a dead engine is an error, not an empty screen.
  if (o.signal?.aborted) return { ending: "stopped", over: [] };
  o.signal?.addEventListener("abort", () => end("stopped"), { once: true, signal: stop.signal });
  const left = await Promise.race([live.read().then(() => false), ended.then((e) => e === "stopped")]);
  if (left || live.problem) {
    live.stop();
    stop.abort();
    if (left) return { ending: "stopped", over: [] };
    throw live.problem;
  }
  const timers: ReturnType<typeof setTimeout>[] = [];
  try {
    if (o.start) {
      live.setAside();
      const narrower = await o.start(async () => {
        // Three seconds at most: somebody has just said yes.
        await Promise.race([live.read(), new Promise((r) => timers.push(setTimeout(r, 3_000)))]);
        live.setAside();
      });
      live.begin(narrower);
      started = true;
    }
    o.ready?.();
    deadline = Date.now() + (o.grace ?? 15_000);
    if (o.timeout !== null) timers.push(setTimeout(() => end("timeout"), o.timeout));
    if (o.expect) timers.push(setTimeout(() => live.look(0), (o.grace ?? 15_000) + 20));
    void listen(o.config, { fetch: o.fetch, signal, on: (m) => live.event(m) });
    await live.read();
    const ending = await ended;
    return { ending, over: [...over.values()] };
  } finally {
    for (const t of timers) clearTimeout(t);
    live.stop();
    stop.abort();
  }
}

/** Lines for a log or an agent: every change once, then how it ended. */
export async function watchLines(o: {
  api: DiversifyClient;
  config: ClientConfig;
  fetch: typeof fetch;
  target: Target;
  options: Pick<WatchOptions, "jsonl" | "untilDone" | "timeout">;
  out: (line: string) => void;
  err: (line: string) => void;
}): Promise<number> {
  const before = new Map<string, LiveItem>();
  const { untilDone, jsonl } = o.options;
  const { ending } = await followLive({
    ...o,
    until: untilDone ? "over" : "stopped",
    timeout: o.options.timeout ?? (untilDone ? 600_000 : null),
    onProblem: () => o.err("diversify: the engine does not answer; still trying.\n"),
    onChange: (item) => {
      const key = `${item.type}:${item.id}`;
      if (jsonl) o.out(`${jsonText({ at: new Date().toISOString(), ...item })}\n`);
      else for (const line of changeLines(before.get(key), item)) o.out(`${new Date().toISOString().slice(11, 19)} ${safeText(line, 600)}\n`);
      if (isOver(item)) before.delete(key);
      else before.set(key, structuredClone(item));
    },
  });
  if (jsonl) o.out(`${jsonText({ at: new Date().toISOString(), type: "end", ending })}\n`);
  else if (ending === "nothing") o.err("Nothing is under way.\n");
  else if (ending === "timeout" && untilDone) o.err("Still going: the time to watch it is over.\n");
  // Asked to watch for a time, and did.
  return ending === "timeout" && !untilDone ? EXIT.ok : exitOf(ending);
}

/** What a command puts in motion; null: nothing to wait for. `before`: it can only be told apart by what was there before the call. */
export function startedBy(command: Pick<Command, "name">, args: Record<string, unknown>): "before" | "after" | null {
  switch (command.name) {
    case "run_strategy_now":
    case "simulate_deposit":
      return "before";
    case "fund_strategy":
      return args.runNow === true ? "before" : null;
    case "manage_execution":
      return args.action === "cancel" ? null : "after";
    case "execute_run":
    case "trade":
    case "withdraw":
    case "send_assets":
    case "execute_convert":
      return "after";
    default:
      return null;
  }
}

/** The ids in an answer that the activity feed knows its operations by. */
export function idsIn(answer: unknown): string[] {
  const ids: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (typeof v !== "object" || v === null || depth > 4) return;
    const e = v as { id?: unknown; status?: unknown; kind?: unknown };
    // An execution answered as itself.
    if (typeof e.id === "string" && typeof e.status === "string" && typeof e.kind === "string") ids.push(e.id);
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === "string" && ["batchId", "groupId", "executionId"].includes(k)) ids.push(x);
      else if (k === "executionIds" && Array.isArray(x)) ids.push(...x.filter((i) => typeof i === "string"));
      else walk(x, depth + 1);
    }
  };
  walk(answer, 0);
  return [...new Set(ids)];
}

/** What to follow for a command: its strategy, or what its answer named. */
export function targetFor(args: Record<string, unknown>, answer?: unknown): Target {
  const ids = answer === undefined ? [] : idsIn(answer);
  if (ids.length > 0) return { ids };
  // Money that has only arrived is bought with later: by its deposit the buy is told from everybody else's.
  const deposit = (answer as { deposit?: { id?: unknown } } | undefined)?.deposit?.id;
  if (typeof deposit === "string") return { depositId: deposit };
  const run = (answer as { run?: { strategyId?: unknown } } | undefined)?.run;
  const strategyId = args.strategyId ?? run?.strategyId;
  return typeof strategyId === "string" ? { strategyId } : {};
}

/** A retry is about one buy: another of its batch that failed before is not its failure. */
export function wellFor(command: Pick<Command, "name">, args: Record<string, unknown>): (item: LiveItem) => boolean {
  return (item) => {
    const leg = command.name === "manage_execution" ? item.legs.find((l) => l.executionId === args.executionId) : undefined;
    return leg ? leg.status === "confirmed" : item.state === "done";
  };
}

export const cannotWait = (command: string): CliError =>
  usageError(`--wait is for a command that starts a buy or a send; ${command} does not.`, "diversify watch follows what is under way.");
