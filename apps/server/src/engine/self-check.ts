import { type AssetKind, type ChainKey, type Placement, TokenQuery } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import type { EventBus } from "../db/events.ts";
import type { LiquidityWatch } from "./liquidity-watch.ts";
import { PRIORITY } from "./liquidity-watch.ts";
import { type PlacementDeps, previewPlacement } from "./placement.ts";
import { representationsOf } from "./representations.ts";
import { lastTradability } from "./tradability.ts";

/**
 * One well-known asset of every kind is looked up, placed and quoted as the owner would do it, so a source that broke without an
 * error is noticed before a buy needs it. Asks no source itself: the quotes are the measuring queue's, one token of each a day.
 */
const KNOWN: { kind: AssetKind; query: string; onlyOn?: ChainKey }[] = [
  { kind: "crypto", query: "LINK" },
  { kind: "stock", query: "NVDA" },
  { kind: "etf", query: "SPY" },
  { kind: "commodity", query: "PAXG", onlyOn: "ethereum" },
];
const DAY_MS = 86_400_000;
const KEY = "selfcheck";

interface State {
  /** The first check: a new server has a day to read its lists and take its first quotes. */
  since: string;
  /** What was wrong at the last check: said once. */
  told: string;
}

export interface SelfCheckDeps extends PlacementDeps {
  bus: Pick<EventBus, "log">;
  liquidity: Pick<LiquidityWatch, "enqueue" | "enqueueSpare" | "position" | "waitOf">;
}

const found = (store: Store, a: (typeof KNOWN)[number]): boolean =>
  a.kind === "stock" || a.kind === "etf"
    ? representationsOf(store, a.query).length > 0
    : store.queryTokens(TokenQuery.parse({ q: a.query, mainnet: true, limit: 5 })).items.length > 0;

/** What doesn't answer for one asset, or null. */
async function problemOf(deps: SelfCheckDeps, a: (typeof KNOWN)[number], now: number): Promise<string | null> {
  if (!found(deps.store, a)) return `${a.query} is not found by a search`;
  // Placed without the queue: this check asks for its own measurement below, once a day.
  const { liquidity, ...reads } = deps;
  const placement: Placement | null = await previewPlacement(reads, { query: a.query, kind: a.kind, buyUsd: 10 }).catch(() => null);
  const passes = (code: string) => (o: Placement["options"][number]) => o.checks.some((c) => c.code === code && c.ok === true);
  if (!placement?.options.some(passes("verified"))) return `${a.query} has no verified token to buy`;
  const here = placement.options.filter((o) => passes("verified")(o) && passes("chain")(o));
  // Its chains are off on this server: nothing to quote.
  if (here.length === 0) return null;
  const quoted = here.some((o) => {
    const last = lastTradability(deps.store, o.chain, o.address);
    return last !== null && now - Date.parse(last.checkedAt) < DAY_MS;
  });
  if (quoted) return null;
  const first = here[0]!;
  liquidity.enqueue({ chain: first.chain, address: first.address, buyUsd: 10 }, { priority: PRIORITY.basket });
  const last = Math.max(...here.map((o) => Date.parse(lastTradability(deps.store, o.chain, o.address)?.checkedAt ?? "1970-01-01")));
  return now - last > 2 * DAY_MS ? `${a.query} had no quote for two days` : null;
}

/** Run hourly: one warning when what doesn't answer changes, and one line when everything answers again. */
export async function selfCheck(deps: SelfCheckDeps): Promise<void> {
  const now = (deps.now?.() ?? new Date()).getTime();
  const state = deps.store.getKv<State>(KEY) ?? { since: new Date(now).toISOString(), told: "" };
  const lists = deps.store.getSettings().marketData.tokenLists;
  const problems: string[] = [];
  for (const a of KNOWN) {
    if (a.onlyOn && !deps.chains.enabled(a.onlyOn)) continue;
    // With the token lists off stocks come from nowhere, and a coin never read is no fault either.
    if (!lists && (a.kind === "stock" || a.kind === "etf" || !found(deps.store, a))) continue;
    const p = await problemOf(deps, a, now);
    if (p) problems.push(p);
  }
  const told = now - Date.parse(state.since) < DAY_MS ? "" : problems.join("; ");
  if (told && told !== state.told) deps.bus.log("warn", "selfcheck", `The daily check of known assets failed: ${told}`);
  else if (!told && state.told) deps.bus.log("info", "selfcheck", "The daily check of known assets passes again");
  deps.store.setKv(KEY, { ...state, told });
}
