import { type ReactNode, useMemo } from "react";
import { BasketInput, type Strategy } from "@diversify/shared";
import { onTargetText, splitText } from "@/features/strategies/holdings-table";
import { useDebounced } from "@/hooks/use-debounced";
import { useNextSplit, useStrategies } from "@/hooks/use-strategies";
import { useT } from "@/lib/i18n";

type BasketItem = BasketInput["items"][number];

const buys = (s: Strategy, basketId: string) => (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds).includes(basketId);

function StrategyEffect({ strategy, basketId, items }: { strategy: Strategy; basketId: string; items: BasketItem[] }) {
  const t = useT();
  const q = useNextSplit(strategy.id, { id: basketId, items });
  if (q.isError) return null;
  if (!q.data) return <li className="text-muted-foreground">{t("baskets.dialog.effectLoading")}</li>;
  const p = q.data;
  const name = strategy.name;
  const text =
    p.heldUsd <= 0
      ? t("baskets.dialog.effectNothing", { name })
      : p.catchUpBps === 0
        ? t("baskets.dialog.effectWeights", { name })
        : t("baskets.dialog.effectFavour", { name, split: splitText(p.rows, t) });
  const target = onTargetText(p, t);
  return (
    <li>
      {text}
      {target && <span className="text-muted-foreground"> {target}</span>}
    </li>
  );
}

/**
 * Before an edit is saved: for every strategy that buys this basket, what its next buys would be with what it holds now
 * and the tokens and weights as they stand in the form. Shown only for a valid basket that a strategy buys; `note` is said under it.
 * A block of the editor's rail.
 */
export function BasketEffect({ basketId, items, note }: { basketId: string; items: BasketItem[]; note?: ReactNode }) {
  const t = useT();
  const strategies = useStrategies();
  const valid = BasketInput.shape.items.safeParse(items).success;
  // Typing a weight must not ask the server on every keystroke.
  const settled = useDebounced(valid ? JSON.stringify(items) : null, 400);
  const proposed = useMemo(() => (settled ? (JSON.parse(settled) as BasketItem[]) : null), [settled]);
  const users = (strategies.data ?? []).filter((s) => buys(s, basketId));
  // While the weights don't add up, say nothing at once: the last valid answer would describe another basket.
  if (users.length === 0 || !proposed || !valid) return null;
  return (
    <section aria-labelledby="b-effect" className="flex flex-col gap-2 text-sm">
      <h3 id="b-effect" className="text-xs font-medium text-muted-foreground">
        {t("baskets.dialog.effectTitle")}
      </h3>
      <ul className="flex flex-col gap-1.5 text-[0.8125rem] leading-snug">
        {users.map((s) => (
          <StrategyEffect key={s.id} strategy={s} basketId={basketId} items={proposed} />
        ))}
      </ul>
      {note}
    </section>
  );
}
