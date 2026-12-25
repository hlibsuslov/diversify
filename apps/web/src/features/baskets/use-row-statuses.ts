import { useQueries } from "@tanstack/react-query";
import { CASH, CHAINS, type Placement } from "@diversify/shared";
import { compareRequest } from "@/components/common/chain-comparison-model";
import { useBuySize } from "@/hooks/buy-context";
import { useDebounced } from "@/hooks/use-debounced";
import { PLACEMENT_KEY } from "@/hooks/use-tokens";
import { useT } from "@/lib/i18n";
import { needsLook, type RowStatus, rowStatus } from "./row-status";
import type { BasketEditor } from "./use-basket-editor";
import { rowKey } from "./weight-math";

/**
 * Every row's One buy line at once, by the row's index in the form, for what looks over the whole basket (the "need a look" count
 * and filter). It asks the server nothing: the liquidity profiles are the editor's one request, and a placement is read only
 * where a row in sight already asked for it. So a row never scrolled to is judged by its profile and the batch alone (no market,
 * can't take the buy, costly), and gains its placement reasons (a failed rule, cheaper on another chain) once it was seen.
 * Null: on its way; undefined: nothing to measure (the stablecoin share, a row without a token). Call it inside the editor's
 * `BuyContext`, as the rows are.
 */
export function useRowStatuses(editor: BasketEditor): (RowStatus | null | undefined)[] {
  const t = useT();
  const { strategyId } = useBuySize();
  // The rows ask at a buy that held still for 400 ms (use-row-placement): the same here, so the keys meet.
  const buys = useDebounced(JSON.stringify(editor.rows.map((r) => editor.buyUsdOf(r))), 400);
  const settled = JSON.parse(buys) as number[];
  const tokens = editor.rows.map((row, i) => {
    const chain = editor.chainOf(row);
    const placed = row.token !== CASH && row.token.length >= 20 && !CHAINS[chain].testnet;
    const buyUsd = settled[i] ?? editor.buyUsdOf(row);
    return { row, chain, req: placed ? { ...compareRequest({ chain, address: row.token }, buyUsd, editor.deposit), ...(strategyId && { strategyId }) } : null };
  });
  const cached = useQueries({ queries: tokens.map(({ req }) => ({ queryKey: [...PLACEMENT_KEY, req], enabled: false })) });
  return tokens.map(({ row, chain }, i) => {
    if (!editor.looked.some((l) => l.chain === chain && l.address === row.token)) return undefined;
    return rowStatus(
      {
        chain,
        token: row.token,
        placement: cached[i]?.data as Placement | undefined,
        profile: editor.liquidity.profileOf(chain, row.token),
        lookup: editor.liquidity.loading ? "loading" : "ready",
        advice: editor.advice.get(rowKey(row)),
      },
      t,
    );
  });
}

/** The rows that need a look, by index in the form: a line that warns, or a weight of 0%. */
export function useRowsToLookAt(editor: BasketEditor): number[] {
  const statuses = useRowStatuses(editor);
  return editor.rows.flatMap((row, i) => (needsLook(statuses[i] ?? null, row.bps) ? [i] : []));
}
