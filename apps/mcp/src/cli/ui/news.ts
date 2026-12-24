import { DepositStatus, ExecutionStatus } from "@diversify/shared";
import { z } from "zod";
import { safeText, usd } from "../../format.ts";

const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("state"), tradingMode: z.enum(["paper", "live"]), killSwitch: z.boolean() }),
  z.object({
    type: z.literal("deposit"),
    deposit: z.object({
      id: z.string(),
      chain: z.string(),
      symbol: z.string().nullable(),
      usdValue: z.number().nullable(),
      status: DepositStatus,
      simulated: z.boolean(),
      lane: z.unknown().optional(),
    }),
  }),
  z.object({
    type: z.literal("execution"),
    execution: z.object({
      id: z.string(),
      batchId: z.string().nullish(),
      groupId: z.string().nullish(),
      strategyId: z.string().nullish(),
      kind: z.string(),
      mode: z.enum(["paper", "live"]),
      status: ExecutionStatus,
      chain: z.string(),
      usdValue: z.number().nullable(),
      error: z.string().nullable(),
    }),
  }),
  z.object({ type: z.literal("event"), event: z.object({ level: z.string(), message: z.string() }) }),
]);

export type News =
  | { state: { tradingMode: "paper" | "live"; killSwitch: boolean } }
  | { line: string; tone: "good" | "bad" | "warn"; of?: { ids: string[]; strategyId: string | null } };

/** What of the engine's stream a person wants to see while doing something else: money arriving, buys ending, trouble. */
export function newsOf(raw: unknown, seen: Set<string>): News | null {
  const parsed = Event.safeParse(raw);
  if (!parsed.success) return null;
  const e = parsed.data;
  // The same deposit or buy is sent at every step; each step worth saying is said once.
  const once = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const worth = (n: number | null) => (n === null ? "" : ` ${usd(n)}`);
  switch (e.type) {
    case "state":
      return { state: { tradingMode: e.tradingMode, killSwitch: e.killSwitch } };
    case "deposit":
      // Money of a strategy's own coming from its other chain is not a deposit.
      if (e.deposit.lane || !once(e.deposit.id)) return null;
      return {
        line: `Deposit${worth(e.deposit.usdValue)}${e.deposit.symbol ? ` in ${safeText(e.deposit.symbol, 20)}` : ""} on ${safeText(e.deposit.chain, 20)}${e.deposit.simulated ? " (test)" : ""}`,
        tone: "good",
        of: { ids: [e.deposit.id], strategyId: null },
      };
    case "execution": {
      const x = e.execution;
      if (!["confirmed", "failed", "held"].includes(x.status) || !once(`${x.id} ${x.status}`)) return null;
      // The log says the same failure once more, as an event.
      if (x.error) seen.add(x.error);
      const what = x.kind === "auto_buy" || x.kind === "manual_buy" ? "Buy" : safeText(x.kind.replaceAll("_", " "), 30);
      const how = x.status === "confirmed" ? "done" : x.status === "held" ? "waits for you" : `failed${x.error ? `: ${safeText(x.error, 120)}` : ""}`;
      return {
        line: `${what}${worth(x.usdValue)} on ${safeText(x.chain, 20)} ${how}${x.mode === "paper" ? " (test)" : ""}`,
        tone: x.status === "confirmed" ? "good" : "bad",
        of: { ids: [x.id, x.batchId, x.groupId].filter((i) => typeof i === "string"), strategyId: x.strategyId ?? null },
      };
    }
    case "event":
      return (e.event.level === "error" || e.event.level === "warn") && !seen.has(e.event.message)
        ? { line: safeText(e.event.message, 200), tone: e.event.level === "error" ? "bad" : "warn" }
        : null;
  }
}
