import { BooksReport, CHAINS, ErrorReport, GasStatus, Overview, Strategy, type LaneWait, type TopUp, type WaitCode } from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../client.ts";
import { safeText, untrusted, usd } from "../format.ts";
import { defineTool, READ_ONLY } from "../toolkit.ts";
import { EXIT } from "./exit.ts";
import type { Command } from "./owner-commands.ts";

/** `diversify check`: one look, for cron and agents, whether anything waits for somebody (docs/design/cli.md, "Check"). */

/** What there is to attend to. Names are a contract: a script filters by them. */
export const ATTENTION = [
  "emergency_stop",
  "vault_missing",
  "vault_locked",
  "chain_down",
  "books_disagree",
  "stuck",
  "engine_hangs",
  "buys_fail",
  "needs_approval",
  "waits_for_money",
  "waits_for_fees",
  "no_gas",
] as const;
export type Attention = (typeof ATTENTION)[number];

export interface Finding {
  code: Attention;
  strategyId: string | null;
  strategy: string | null;
  chain: string | null;
  message: string;
  /** What to do or where to look further. */
  next: string;
}

/** What the engine answered. Gas is asked for only where a buy would be signed; a wallet that did not answer is null. */
export interface Facts {
  overview: Overview;
  books: BooksReport;
  errors: ErrorReport;
  strategies: readonly Strategy[];
  gas: ReadonlyMap<string, GasStatus | null>;
}

/** Longer than any single step takes: the loop it belongs to does not go round any more. */
const HANGS_SEC = 15 * 60;
/** Waiting for the US market to open is the plan, not a failure. */
const MARKET_CLOSED = "DVF-BUY-010";

type About = Partial<Pick<Finding, "strategyId" | "strategy" | "chain">>;
const finding = (code: Attention, message: string, next: string, about: About = {}): Finding => ({
  code,
  strategyId: null,
  strategy: null,
  chain: null,
  ...about,
  message,
  next,
});

function ofEngine({ overview: o, books }: Facts): Finding[] {
  const hangs = (books.loops ?? []).filter((l) => (l.oldestStepSec ?? 0) > HANGS_SEC);
  return [
    ...(o.killSwitch ? [finding("emergency_stop", "The emergency stop is on: nothing is bought.", "diversify resume-trading, by the owner")] : []),
    ...(!o.vault.initialized
      ? [finding("vault_missing", "There is no vault yet: nothing can be signed.", "diversify create-vault, by the owner")]
      : !o.vault.unlocked
        ? [finding("vault_locked", "The vault is locked: nothing can be signed.", "diversify unlock-vault, by the owner")]
        : []),
    ...o.chains
      .filter((c) => c.enabled && !c.healthy && c.lastCheckedAt !== null)
      .map((c) => finding("chain_down", `${c.name} does not answer.`, "diversify get-overview --pick chains", { chain: c.key })),
    ...hangs.map((l) =>
      finding("engine_hangs", `The ${l.loop} loop has been in one step for ${Math.round(l.oldestStepSec! / 60)} minutes.`, "Look at the server's log."),
    ),
  ];
}

function ofBooks({ books }: Facts): Finding[] {
  const about = (x: { strategyId: string | null; strategyName: string | null; chain: string }): About => ({
    strategyId: x.strategyId,
    strategy: x.strategyName,
    chain: x.chain,
  });
  return [
    ...books.mismatches.map((m) => finding("books_disagree", `The books disagree: ${m.kind}.`, "diversify get-books-status", about(m))),
    ...books.stuck.map((s) =>
      finding(
        "stuck",
        `A ${s.kind} is stuck since ${s.since}: ${s.reason.replaceAll("_", " ")} (${s.id}).`,
        `diversify get-books-status; the owner can: ${s.action.replaceAll("_", " ")}`,
        about(s),
      ),
    ),
  ];
}

const ofErrors = ({ errors }: Facts): Finding[] =>
  errors.codes
    .filter((c) => c.code !== MARKET_CLOSED)
    .flatMap((c) =>
      c.strategies
        .filter((s) => !s.resolved)
        .map((s) =>
          finding("buys_fail", `${c.title} (${c.code}): ${s.count} in the last day, not gone through since.`, "diversify get-error-report --days 1", {
            strategyId: s.strategyId,
            strategy: s.name,
            chain: s.chains[0] ?? null,
          }),
        ),
    );

const APPROVAL: readonly WaitCode[] = ["approval", "declined"];
const FEES: readonly WaitCode[] = ["fee", "noRoute"];

const deposit = (t: TopUp): string => `Send ${usd(t.depositUsd)} of ${t.coin} on ${CHAINS[t.chain].name} to ${t.address}`;

/** Money of one lane that cannot go where it is to be spent. */
function ofOwed(w: LaneWait, at: About): Finding[] {
  const code = w.wait?.code;
  const money = `${usd(w.usd)} for ${CHAINS[w.toChain].name}`;
  if (code && APPROVAL.includes(code))
    return [finding("needs_approval", `${money} waits for the owner's approval of the transfer.`, "The owner, in the panel", at)];
  if (code && FEES.includes(code))
    return [finding("waits_for_fees", `${money} is too little to move for its fee: ${safeText(w.reason, 200)}`, "A larger deposit, or a higher fee limit", at)];
  return [];
}

/** The owner told it to gather this much first: a pot below that is the plan. */
const gathers = (s: Strategy): boolean => s.schedule.mode === "threshold" || (s.minBatchUsd ?? 0) > 0;

/** A strategy that is on and holds money it can't spend. One that waits for its next run, or for the market, does what it should. */
function ofStrategy(s: Strategy): Finding[] {
  const at: About = { strategyId: s.id, strategy: s.name, chain: s.chain };
  const short = (t: TopUp | null | undefined, chain: string): Finding[] =>
    t && !gathers(s) ? [finding("waits_for_money", `The pot is ${usd(t.missingUsd)} short of a buy within the fee limit.`, deposit(t), { ...at, chain })] : [];
  return [
    ...short(s.state.topUp, s.chain),
    ...s.state.lanes.flatMap((l) => [...short(l.topUp, l.chain), ...l.owed.flatMap((w) => ofOwed(w, { ...at, chain: l.chain }))]),
  ];
}

const walletsOf = (s: Strategy): { walletId: string; chain: string }[] => (s.lanes.length > 0 ? s.lanes : [{ walletId: s.walletId, chain: s.chain }]);

function ofGas(s: Strategy, gas: Facts["gas"]): Finding[] {
  return walletsOf(s).flatMap(({ walletId, chain }) => {
    const g = gas.get(walletId);
    if (!g || g.runway === null || g.runway >= 1) return [];
    const coin = CHAINS[chain as keyof typeof CHAINS].nativeSymbol;
    return [
      finding("no_gas", `Its wallet has too little ${coin} for one more swap.`, `Send ${coin} to it: diversify get-deposit-addresses`, {
        strategyId: s.id,
        strategy: s.name,
        chain,
      }),
    ];
  });
}

/** Everything that waits for somebody, the engine as a whole first. */
export function attention(facts: Facts): Finding[] {
  const on = facts.strategies.filter((s) => s.enabled);
  return [...ofEngine(facts), ...ofBooks(facts), ...ofErrors(facts), ...on.flatMap(ofStrategy), ...on.flatMap((s) => ofGas(s, facts.gas))];
}

async function readFacts(api: DiversifyClient): Promise<{ facts: Facts; unchecked: string[] }> {
  const [overview, books, errors, strategies] = await Promise.all([
    api.get("/api/overview", Overview),
    api.get("/api/diagnostics/books", BooksReport),
    api.get("/api/errors", ErrorReport, { query: { days: 1 } }),
    api.get("/api/strategies", z.array(Strategy)),
  ]);
  // In test mode nothing is paid for, and the simulator has no fees to run out of.
  const wallets = overview.tradingMode === "live" ? strategies.filter((s) => s.enabled).flatMap(walletsOf) : [];
  const ids = [...new Set(wallets.filter((w) => w.chain !== "mock").map((w) => w.walletId))];
  const gas = new Map<string, GasStatus | null>();
  await Promise.all(
    ids.map(async (id) => gas.set(id, await api.get(`/api/wallets/${encodeURIComponent(id)}/gas`, GasStatus, { timeoutMs: 15_000 }).catch(() => null))),
  );
  return {
    facts: { overview, books, errors, strategies, gas },
    unchecked: ids.filter((id) => gas.get(id) === null).map((id) => `network fees of wallet ${id}`),
  };
}

/** What strategies that are on wait for, in the engine's words. Normal or not, it is worth reading; only a finding above changes the exit code. */
const waiting = (strategies: readonly Strategy[]) =>
  strategies.filter((s) => s.enabled && s.state.waitingReason !== null).map((s) => ({ strategyId: s.id, strategy: s.name, reason: s.state.waitingReason! }));

function checkText(found: readonly Finding[], ignored: number, unchecked: readonly string[], waits: ReturnType<typeof waiting>): string {
  const lines = found.map((f) => {
    const about = [f.strategy ? untrusted(f.strategy, 60) : null, f.chain].filter(Boolean).join(", ");
    return `${f.code}${about ? ` (${about})` : ""}: ${f.message} Next: ${f.next}`;
  });
  return [
    ...(lines.length > 0 ? lines : [ignored > 0 ? "Nothing else." : "All well."]),
    ...(ignored > 0 ? [`Ignored: ${ignored}.`] : []),
    ...waits.map((w) => `Waiting (${untrusted(w.strategy, 60)}): ${safeText(w.reason, 240)}`),
    ...unchecked.map((u) => `Could not look at: ${u}`),
  ].join("\n");
}

export const checkCommand = (): Command => ({
  ...defineTool({
    name: "check",
    title: "Does anything need attention",
    description:
      "One look for cron and agents: emergency stop, vault locked, a chain that does not answer, books that disagree, stuck or failing buys, transfers that wait for an approval, strategies that are on and wait for money, for a lower fee or for the coin that pays network fees. Changes nothing. Exit code 0: all well; 1: something needs attention, a line each on stdout; 4 and 75: it could not look. What strategies wait for in the ordinary way (the next run, the market, a pot that grows to a set size) is listed and changes nothing.",
    inputSchema: {
      ignore: z
        .array(z.enum(ATTENTION))
        .default([])
        .describe(
          "Leave these out, for a state that is meant to be: for example vault_locked where the owner opens it only to buy. They are counted, not shown.",
        ),
    },
    annotations: READ_ONLY,
    async run({ ignore }, { api }) {
      const { facts, unchecked } = await readFacts(api);
      const all = attention(facts);
      const found = all.filter((f) => !ignore.includes(f.code));
      const ignored = all.length - found.length;
      const waits = waiting(facts.strategies);
      return { text: checkText(found, ignored, unchecked, waits), data: { ok: found.length === 0, attention: found, ignored, waiting: waits, unchecked } };
    },
  }),
  exit: (data) => (data.ok ? EXIT.ok : EXIT.failed),
});
