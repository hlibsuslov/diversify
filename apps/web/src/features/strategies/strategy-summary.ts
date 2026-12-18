import type { Basket } from "@diversify/shared";
import { tNow } from "@/lib/i18n";
import { speedLabel } from "./speed-presets";
import type { StrategyDraft } from "./strategy-draft";

/** Name used when the field is left blank: the basket and the speed, e.g. "Blue chips · Economy". */
export function autoStrategyName(d: StrategyDraft, baskets: Basket[]): string {
  const what =
    d.allocMode === "rotation"
      ? tNow("strategies.summary.autoRotation")
      : (baskets.find((b) => b.id === d.basketId)?.name ?? tNow("strategies.summary.autoNew"));
  return `${what} · ${speedLabel(d)}`.slice(0, 80);
}
