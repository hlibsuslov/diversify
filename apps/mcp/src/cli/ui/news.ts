import { DepositStatus, ExecutionStatus } from "@diversify/shared";
import { z } from "zod";
import { requestHeaders, type ClientConfig } from "../../client.ts";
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

export type News = { state: { tradingMode: "paper" | "live"; killSwitch: boolean } } | { line: string; tone: "good" | "bad" | "warn" };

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
      };
    }
    case "event":
      return (e.event.level === "error" || e.event.level === "warn") && !seen.has(e.event.message)
        ? { line: safeText(e.event.message, 200), tone: e.event.level === "error" ? "bad" : "warn" }
        : null;
  }
}

const MOST = 1_000_000;

/** Follows the engine's events until `signal`; a lost connection is made again, ever more slowly. */
export async function follow(config: ClientConfig, o: { fetch: typeof fetch; signal: AbortSignal; say: (news: News) => void }): Promise<void> {
  const seen = new Set<string>();
  let wait = 1_000;
  while (!o.signal.aborted) {
    try {
      const res = await o.fetch(`${config.baseUrl}/api/stream`, {
        headers: { ...requestHeaders(config), accept: "text/event-stream" },
        signal: o.signal,
        redirect: "error",
      });
      // Signed out: the next command says so, this does not.
      if (res.status === 401 || res.status === 403) return;
      if (res.ok && res.body) {
        wait = 1_000;
        let rest = "";
        for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
          rest += part;
          const messages = rest.split("\n\n");
          rest = messages.pop()!;
          if (rest.length > MOST) rest = "";
          for (const message of messages) {
            if (!message.startsWith("data: ")) continue;
            let news: News | null = null;
            try {
              news = newsOf(JSON.parse(message.slice(6)), seen);
            } catch {
              continue;
            }
            if (news) o.say(news);
          }
        }
      }
    } catch {
      // Down or restarting: tried again below.
    }
    if (o.signal.aborted) return;
    await new Promise<void>((next) => {
      const timer = setTimeout(next, wait);
      o.signal.addEventListener("abort", () => (clearTimeout(timer), next()), { once: true });
    });
    wait = Math.min(60_000, wait * 2);
  }
}
