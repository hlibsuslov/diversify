/** What the mascot in the top bar thinks of, and when (engine-mascot.tsx). Pure: use-thoughts.ts brings the tokens and the clock. */
import { assetKindOf, CHAIN_STABLES, commodityToken, isStaleFigure, marketFigures, shareTicker, stockCompany, type Token } from "@diversify/shared";
import { onceMs } from "@/components/common/mascot-play";
import { formatPct } from "@/lib/format";
import type { MessageKey, Translate } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";

type NamedToken = Pick<Token, "chain" | "address" | "symbol" | "assetClass" | "stock">;
/** `id` is what it is about: the same is not told twice in a while. */
export type Thought =
  | { id: string; about: "own"; key: MessageKey }
  | { id: string; about: "move" | "quiet" | "biggest"; token: NamedToken; pct: number }
  | { id: string; about: "breadth"; up: number; down: number };

type OwnKey = keyof typeof en.thoughts.own;
export const OWN_THOUGHTS: readonly Thought[] = (Object.keys(en.thoughts.own) as OwnKey[]).map((k) => ({
  id: `own:${k}`,
  about: "own",
  key: `thoughts.own.${k}`,
}));

/** A move of this many percent is news, one under QUIET_PCT is quiet; what lies between is neither. */
const MOVE_PCT = 1;
const QUIET_PCT = 0.2;
const MOVES = 6;
const QUIETS = 2;
/** From how many tokens on "the biggest of all" and "so many up, so many down" say something. */
const ENOUGH = 4;
/** A ticker longer than this is somebody's advertisement. */
const SYMBOL_MAX = 12;
const COMPANY_MAX = 16;

const isStable = (t: NamedToken) => CHAIN_STABLES[t.chain].some((s) => s.address.toLowerCase() === t.address.toLowerCase());

/** The 24-hour change the panel shows for it, while it is fresh and real: a simulated market makes no news, nor does a token its issuer halted. */
function changeOf(token: Token, now: number): number | null {
  if (token.stock?.halted) return null;
  const { change } = marketFigures(token);
  return change.asOf === null || change.source === "simulator" || isStaleFigure(change, now) ? null : change.value;
}

/**
 * What can be told of these tokens, all of it true: a change over 24 hours that is fresh. `complete`: `basket` is every token of the baskets, so
 * that something can be said of all of them; it is said only when each has a fresh change.
 */
export function marketNews(
  { basket, followed, complete }: { basket: readonly Token[]; followed: readonly Token[]; complete: boolean },
  now: number,
): Thought[] {
  const measured = (tokens: readonly Token[]) => {
    const bySymbol = new Map<string, { token: Token; pct: number | null }>();
    for (const token of tokens) {
      if (isStable(token) || bySymbol.has(token.symbol)) continue;
      bySymbol.set(token.symbol, { token, pct: changeOf(token, now) });
    }
    return [...bySymbol.values()];
  };
  const known = (rows: ReturnType<typeof measured>) =>
    rows.flatMap(({ token, pct }) => (pct === null ? [] : [{ token, pct }])).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));

  const each = known(measured([...basket, ...followed])).filter(({ token }) => token.symbol.length <= SYMBOL_MAX);
  const one = (about: "move" | "quiet" | "biggest", { token, pct }: { token: Token; pct: number }): Thought => ({
    id: `token:${token.symbol}`,
    about,
    token,
    pct,
  });
  const news = [
    ...each
      .filter(({ pct }) => Math.abs(pct) >= MOVE_PCT)
      .slice(0, MOVES)
      .map((m) => one("move", m)),
    ...each
      .filter(({ pct }) => Math.abs(pct) < QUIET_PCT)
      .slice(-QUIETS)
      .map((m) => one("quiet", m)),
  ];

  const mine = measured(basket);
  const all = known(mine);
  const top = all[0];
  if (!complete || !top || all.length < mine.length || all.length < ENOUGH) return news;
  if (Math.abs(top.pct) >= MOVE_PCT && top.token.symbol.length <= SYMBOL_MAX) news.unshift(one("biggest", top));
  news.push({ id: "breadth", about: "breadth", up: all.filter((m) => m.pct > 0).length, down: all.filter((m) => m.pct < 0).length });
  return news;
}

/** Its own thoughts come again when three quarters of them were seen; a piece of news after this many thoughts. */
const OWN_REST = Math.ceil(OWN_THOUGHTS.length * 0.75);
const NEWS_REST = 12;
const NEWS_CHANCE = 0.6;

/** After news comes a thought of its own, always. */
export const mayTellNews = (seen: readonly string[]): boolean => seen.length === 0 || seen.at(-1)!.startsWith("own:");

/** What it thinks of next. `seen`: the ids of all it has thought so far, the last at the end. */
export function nextThought(news: readonly Thought[], seen: readonly string[], chance: () => number = Math.random): Thought {
  const pick = (from: readonly Thought[]): Thought => from[Math.min(Math.floor(chance() * from.length), from.length - 1)]!;
  const told = new Set(seen.slice(-NEWS_REST));
  const fresh = mayTellNews(seen) ? news.filter((n) => !told.has(n.id)) : [];
  if (fresh.length > 0 && chance() < NEWS_CHANCE) return pick(fresh);
  const thought = new Set(seen.filter((id) => id.startsWith("own:")).slice(-OWN_REST));
  return pick(OWN_THOUGHTS.filter((o) => !thought.has(o.id)));
}

/** How long it thinks of nothing first, after it came and after each thought: one to three minutes. */
export const pauseMs = (chance = Math.random()): number => 60_000 + chance * 120_000;
/** How long a line stands: time to notice it, to read it, and for the figure to think it through. */
export const standsMs = (text: string): number => Math.max(onceMs("think"), Math.min(4_000 + text.length * 60, 8_000));

/** A share's token by the company too, since the change is the token's own; gold by its name. */
function nameOf(t: Translate, token: NamedToken): string {
  const { symbol } = token;
  const company = assetKindOf(token) === "stock" ? stockCompany(shareTicker(token)) : null;
  if (company && company.length <= COMPANY_MAX) return `${company} (${symbol})`;
  return commodityToken(token.chain, token.address)?.underlying === "XAU" ? t("thoughts.gold", { symbol }) : symbol;
}

export function thoughtText(t: Translate, thought: Thought): string {
  if (thought.about === "own") return t(thought.key);
  if (thought.about === "breadth") return t("thoughts.news.breadth", { up: thought.up, down: thought.down });
  const { about, token, pct } = thought;
  const name = about === "biggest" ? token.symbol : nameOf(t, token);
  return t(`thoughts.news.${about}`, { name, pct: formatPct(pct, { sign: true, digits: 1 }) });
}
