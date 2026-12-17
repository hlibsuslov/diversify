import type { AddressBookEntry, Basket, ChainKey, Wallet } from "@diversify/shared";
import { shortMiddle } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { costsSummary, scheduleSummary, stocksSummary } from "./advanced-summary";
import type { FormSection } from "./settings-form-model";
import { detectTiming, speedLabel, timingLabel } from "./speed-presets";
import { percentValue, triggerAssets, type StrategyDraft } from "./strategy-draft";
import type { SummaryValue } from "./strategy-form-nav";
import { depositWords } from "./strategy-words";

interface Context {
  chain: ChainKey | undefined;
  wallet: Wallet | undefined;
  baskets: Basket[];
  /** The address book, to name the destination. */
  book: readonly AddressBookEntry[];
  /** How many detail rows differ from the defaults. */
  customized: number;
}

/** The strategy read back group by group, for the summary rail. */
export function summaryValues(d: StrategyDraft, ctx: Context): Record<FormSection, SummaryValue> {
  const t = tNow;
  const missing = (text: string): SummaryValue => ({ text, missing: true });

  let source: SummaryValue;
  if (!ctx.chain) source = missing(t("strategies.source.chooseWallet"));
  else if (d.addressMode === "new") source = { text: `${t("strategies.source.newShort")} · ${depositWords(ctx.chain, 100, triggerAssets(d))}` };
  else {
    const pct = percentValue(d);
    const words = depositWords(ctx.chain, Number.isFinite(pct) ? pct : 0, triggerAssets(d));
    source = { text: ctx.wallet ? `${ctx.wallet.label} · ${words}` : words };
  }

  let allocation: SummaryValue;
  if (d.allocMode === "rotation")
    allocation =
      d.rotationBasketIds.length >= 2
        ? { text: t("strategies.card.rotation", { count: d.rotationBasketIds.length }) }
        : missing(t("strategies.allocation.addBasket"));
  else {
    const basket = ctx.baskets.find((b) => b.id === d.basketId);
    allocation = basket ? { text: basket.name } : missing(t("strategies.allocation.chooseBasket"));
  }

  const timing = detectTiming(d);
  let destination: SummaryValue = { text: t("strategies.destination.hold") };
  if (d.destMode === "forward") {
    const to = d.forwardTo.trim();
    const entry = ctx.book.find((e) => e.chain === ctx.chain && e.address.toLowerCase() === to.toLowerCase());
    destination = entry ? { text: entry.label } : to ? { text: shortMiddle(to, 6, 4) } : missing(t("strategies.destination.choose"));
  }

  return {
    name: { text: d.name.trim() || autoStrategyName(d, ctx.baskets) },
    source,
    allocation,
    timing: { text: timing === "custom" ? scheduleSummary(d) : timingLabel(timing) },
    stocks: { text: stocksSummary(d) },
    destination,
    fee: { text: costsSummary(d) },
    advanced: { text: ctx.customized > 0 ? t("strategies.settings.changedCount", { count: ctx.customized }) : t("strategies.settings.defaults") },
  };
}

/** Name used when the field is left blank: the basket and the speed, e.g. "Blue chips · Economy". */
export function autoStrategyName(d: StrategyDraft, baskets: Basket[]): string {
  const what =
    d.allocMode === "rotation"
      ? tNow("strategies.summary.autoRotation")
      : (baskets.find((b) => b.id === d.basketId)?.name ?? tNow("strategies.summary.autoNew"));
  return `${what} · ${speedLabel(d)}`.slice(0, 80);
}
