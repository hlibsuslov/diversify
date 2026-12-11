import type { Basket, ChainKey } from "@diversify/shared";
import { withDollar } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { speedLabel } from "./speed-presets";
import { percentValue, triggerAssets, type StrategyDraft } from "./strategy-draft";
import { intervalPhrase, lowerFirst, payingList, payingWith } from "./strategy-words";

interface Context {
  walletLabel: string | undefined;
  chain: ChainKey | undefined;
  nativeSymbol: string | undefined;
  baskets: Basket[];
}

const FEE_WORD = { economy: "strategies.summary.feeLow", standard: "strategies.summary.feeNormal", fast: "strategies.summary.feeHigh" } as const;

/** The strategy in two plain sentences: what is set aside, and what it buys when. */
export function describeStrategy(d: StrategyDraft, ctx: Context): string[] {
  const t = tNow;
  const pct = percentValue(d);
  const share = Number.isFinite(pct) ? `${pct}%` : t("strategies.summary.share");

  const paying = payingWith(ctx.chain, triggerAssets(d));
  const symbol = ctx.nativeSymbol ?? t("strategies.summary.nativeCoin");
  const assets =
    payingList(
      paying,
      symbol,
      (n, other) => t.plural(other ? "strategies.summary.otherTokens" : "strategies.summary.chosenTokens", n),
      t("strategies.summary.orJoin"),
    ) || t("strategies.summary.noAssets");
  const wallet = ctx.walletLabel ? t("strategies.summary.toWallet", { label: ctx.walletLabel }) : t("strategies.summary.toTheWallet");
  const kind = paying.any ? (paying.native ? "AnyNative" : "Any") : "Specific";
  const first =
    d.addressMode === "new"
      ? t(`strategies.summary.new${kind}`, { assets, symbol })
      : t(`strategies.summary.existing${kind}`, { share, assets, wallet, symbol });

  const when = lowerFirst(
    d.scheduleMode === "per_deposit"
      ? t("strategies.schedule.perDeposit")
      : d.scheduleMode === "threshold"
        ? t("strategies.schedule.threshold", { amount: withDollar(d.thresholdUsd || t("strategies.summary.unknownAmount")) })
        : intervalPhrase(d.every, d.atUtc, Number(d.weekday)),
  );

  let what: string;
  if (d.allocMode === "basket") {
    const basket = ctx.baskets.find((b) => b.id === d.basketId);
    what = basket
      ? t("strategies.summary.basketNamed", { name: basket.name })
      : d.basketId
        ? t("strategies.summary.basketUnknown")
        : t("strategies.summary.basketChoose");
  } else {
    what = d.rotationBasketIds.length >= 2 ? t.plural("strategies.summary.rotationOf", d.rotationBasketIds.length) : t("strategies.summary.rotationIncomplete");
  }
  return [first, t("strategies.summary.buys", { what, when, fee: t(FEE_WORD[d.feeLevel]) })];
}

/** Name used when the field is left blank: the basket and the speed, e.g. "Blue chips · Economy". */
export function autoStrategyName(d: StrategyDraft, baskets: Basket[]): string {
  const what =
    d.allocMode === "rotation"
      ? tNow("strategies.summary.autoRotation")
      : (baskets.find((b) => b.id === d.basketId)?.name ?? tNow("strategies.summary.autoNew"));
  return `${what} · ${speedLabel(d)}`.slice(0, 80);
}
