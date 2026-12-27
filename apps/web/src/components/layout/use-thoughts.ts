import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { type Basket, CASH, type ChainKey, type Token, type Watchlist } from "@diversify/shared";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { usePrivacy } from "@/lib/privacy";
import { qk } from "@/lib/query-keys";
import { marketNews, mayTellNews, nextThought, pauseMs, standsMs, type Thought, thoughtText } from "./thoughts";

/** Asked for at most this often, and at most so many tokens: news is a pastime, not a feed. */
const FRESH_MS = 5 * 60_000;
const BASKET_TOKENS = 30;
const FOLLOWED_TOKENS = 10;

type Ref = { chain: ChainKey; address: string };

/** What the pages have read already; the tokens of the baskets, and those that are followed. */
function known(qc: QueryClient) {
  const own = new Map<string, Ref>();
  for (const basket of qc.getQueryData<Basket[]>(qk.baskets) ?? [])
    for (const { token, chain = basket.chain } of basket.items) if (token !== CASH) own.set(`${chain}:${token}`, { chain, address: token });
  const basket = [...own.values()];
  const followed = qc.getQueryData<Watchlist>(qk.watchlist)?.tokens ?? [];
  return { basket: basket.slice(0, BASKET_TOKENS), followed: followed.slice(0, FOLLOWED_TOKENS), cut: basket.length > BASKET_TOKENS };
}

function newsIn(qc: QueryClient): Thought[] {
  const { basket, followed, cut } = known(qc);
  const read = (refs: readonly Ref[]) => refs.flatMap((r) => qc.getQueryData<Token>(qk.token(r.chain, r.address)) ?? []);
  const tokens = read(basket);
  return marketNews({ basket: tokens, followed: read(followed), complete: !cut && tokens.length === basket.length }, Date.now());
}

/** The same answers the pages use, by their own keys. What can't be read makes no news, and no noise. */
async function readUp(qc: QueryClient): Promise<void> {
  const ask = <T>(queryKey: readonly unknown[], path: string) =>
    qc.prefetchQuery({ queryKey, queryFn: () => api.get<T>(path), staleTime: FRESH_MS, retry: false });
  const followedKnown = qc.getQueryData(qk.watchlist) !== undefined;
  await Promise.all([ask<Basket[]>(qk.baskets, "/baskets"), followedKnown || ask<Watchlist>(qk.watchlist, "/watchlist")]);
  const { basket, followed } = known(qc);
  await Promise.all([...basket, ...followed].map((r) => ask<Token>(qk.token(r.chain, r.address), `/tokens/${r.chain}/${r.address}`)));
}

/** Where the text stands is too narrow, or something that matters more is being said or asked. */
const BUSY = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-sonner-toast]';
const fits = (room: RefObject<HTMLElement | null>) => (room.current?.offsetWidth ?? 0) > 0 && !document.querySelector(BUSY);

const onVisibility = (listener: () => void) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

/** All it has thought of since the page was opened: another page of the panel doesn't start it over. */
const seen: string[] = [];
/** A second press this soon is part of the first. */
const SAME_PRESS_MS = 1_200;

/**
 * Now and then a thought, while `calm`: the line, or null. `ask` has one at once. `room` is where the line stands, and has no width where there
 * is no room for it.
 */
export function useThoughts(calm: boolean, room: RefObject<HTMLElement | null>): { text: string | null; ask: () => void } {
  const t = useT();
  const qc = useQueryClient();
  const [hidden] = usePrivacy();
  const visible = useSyncExternalStore(onVisibility, () => document.visibilityState === "visible");
  const may = calm && visible;
  const [now, setNow] = useState<{ thought: Thought; since: number } | null>(null);
  const text = may && now ? thoughtText(t, now.thought) : null;
  const stands = text === null ? 0 : standsMs(text);

  useEffect(() => {
    if (!may) return setNow(null);
    if (now) {
      const id = setTimeout(() => setNow(null), stands);
      return () => clearTimeout(id);
    }
    let gone = false;
    let id: ReturnType<typeof setTimeout>;
    const wait = () => {
      id = setTimeout(async () => {
        if (!fits(room)) return wait();
        if (!hidden && mayTellNews(seen)) await readUp(qc);
        if (!gone) setNow(think(qc, hidden));
      }, pauseMs());
    };
    wait();
    return () => {
      gone = true;
      clearTimeout(id);
    };
  }, [may, now, stands, hidden, qc, room]);

  const ask = () => {
    if (may && fits(room) && !(now && Date.now() - now.since < SAME_PRESS_MS)) setNow(think(qc, hidden));
  };
  return { text, ask };
}

/** With the amounts hidden somebody may look on: what is in the baskets is not told then. */
function think(qc: QueryClient, hidden: boolean): { thought: Thought; since: number } {
  const thought = nextThought(hidden ? [] : newsIn(qc), seen);
  seen.push(thought.id);
  return { thought, since: Date.now() };
}
