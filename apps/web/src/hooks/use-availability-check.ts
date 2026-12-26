import { useEffect } from "react";
import { type InfiniteData, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AvailabilityCheck, AvailabilityDepth, ChainKey, TradabilitySummary } from "@diversify/shared";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import type { TokenPage } from "@/lib/types";
import { LIST_KEY, PAGED_KEY, PLACEMENT_KEY } from "./use-tokens";

/**
 * One token's availability check, started by a person (POST /api/tokens/:chain/:address/check) and followed until it ends. Where it
 * stands is kept in the query cache, so the list and the dialog show the same check, and it outlives both: a page turned or a dialog
 * closed meanwhile still gets the answer.
 */
export interface CheckView extends Pick<AvailabilityCheck, "state" | "wait" | "steps" | "availability"> {
  /** Why the server refused it, or couldn't be asked, in the panel's language. */
  refused: string | null;
}

interface Asked {
  chain: ChainKey;
  address: string;
  depth: AvailabilityDepth;
}

/** How often a check that waits or runs is read again. Reading asks no venue. */
const POLL_MS = 1_000;
/** Reads that may fail in a row before the panel stops following. */
const MAX_LOST = 3;

const pathOf = ({ chain, address }: Asked) => `/tokens/${chain}/${address}/check`;
export const checkKey = ({ chain, address, depth }: Asked) => ["availability-check", chain, address, depth] as const;
export const isPending = (v: Pick<CheckView, "state"> | undefined): boolean => v?.state === "waiting" || v?.state === "running";

/** Puts the answer where the token is listed, in place: a filtered list keeps the row until it is loaded again. */
export function showInLists(qc: QueryClient, { chain, address }: Pick<Asked, "chain" | "address">, availability: TradabilitySummary): void {
  const put = (page: TokenPage): TokenPage =>
    page.items.some((t) => t.chain === chain && t.address === address)
      ? { ...page, availability: { ...page.availability, [`${chain}:${address}`]: availability } }
      : page;
  qc.setQueriesData<TokenPage>({ queryKey: LIST_KEY }, (page) => page && put(page));
  qc.setQueriesData<InfiniteData<TokenPage>>({ queryKey: PAGED_KEY }, (data) => data && { ...data, pages: data.pages.map(put) });
  void qc.invalidateQueries({ queryKey: ["tokens", "representations"] });
}

const following = new Set<string>();

/** Starts the check, or joins the one that runs, and follows it to its end. Null: this panel follows it already. */
export async function runCheck(qc: QueryClient, asked: Asked): Promise<CheckView | null> {
  const key = checkKey(asked);
  const id = key.join(":");
  if (following.has(id)) return null;
  following.add(id);
  const known = qc.getQueryData<CheckView>(key)?.availability ?? null;
  const none = { wait: null, steps: [], availability: known, refused: null };
  const show = (v: CheckView) => qc.setQueryData<CheckView>(key, v);
  let last: CheckView = { ...none, state: "waiting" };
  try {
    // A read still on its way would answer "nobody asked" over it.
    await qc.cancelQueries({ queryKey: key });
    show(last);
    last = { ...(await api.post<AvailabilityCheck>(pathOf(asked), { depth: asked.depth })), refused: null };
    for (let lost = 0; isPending(last); ) {
      show(last);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        last = { ...(await api.get<AvailabilityCheck>(pathOf(asked), { depth: asked.depth })), refused: null };
        lost = 0;
      } catch (err) {
        if (++lost === MAX_LOST) throw err;
      }
    }
    // Nobody's check any more: the server started again while it ran.
    if (last.state === "idle") last = { ...last, state: "failed" };
  } catch (err) {
    last = { ...none, state: "failed", refused: err instanceof Error ? err.message : String(err) };
  } finally {
    following.delete(id);
  }
  show(last);
  if (last.availability) showInLists(qc, asked, last.availability);
  // The ladder is what placement, the liquidity profile and the token's quotes read; a quick check is kept apart from them.
  if (asked.depth === "full")
    for (const queryKey of [["liquidity"], PLACEMENT_KEY, qk.token(asked.chain, asked.address)]) void qc.invalidateQueries({ queryKey });
  return last;
}

/** `read`: ask how the check stands when shown (a dialog); a list only shows the checks started from it. */
export function useAvailabilityCheck(chain: ChainKey, address: string, depth: AvailabilityDepth, opts: { read?: boolean } = {}) {
  const qc = useQueryClient();
  const read = opts.read ?? false;
  const { data, isError, refetch } = useQuery({
    queryKey: checkKey({ chain, address, depth }),
    queryFn: async ({ signal }): Promise<CheckView> => ({
      ...(await api.get<AvailabilityCheck>(pathOf({ chain, address, depth }), { depth }, signal)),
      refused: null,
    }),
    enabled: read,
    retry: false,
  });
  const pending = isPending(data);
  useEffect(() => {
    // Started from another tab, or before this page was loaded.
    if (read && pending) void runCheck(qc, { chain, address, depth });
  }, [qc, read, pending, chain, address, depth]);
  return { check: data, pending, lost: isError && !data, reread: refetch, start: () => runCheck(qc, { chain, address, depth }) };
}
