/**
 * The one line a basket row says about a buy of its token ("One buy"): the first thing that applies, in a fixed order; the rest is
 * in the row's details. Plain data, tested on its own (test/row-status.test.ts). Nothing is judged here: the rules' verdict comes
 * from the placement, the grade from the liquidity profile, the advice from @diversify/shared.
 */
import type { ChainKey, LiquidityAdvice, Placement } from "@diversify/shared";
import { sameToken, stateText } from "@/components/common/chain-comparison-model";
import { noFillAdvice } from "@/components/common/liquidity-chip";
import { type ChipModel, type ChipTone, chipModel, chipText, sizeText } from "@/components/common/liquidity-chip-model";
import type { LiquidityView, LookupState } from "@/hooks/use-liquidity";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import type { Translate } from "@/lib/i18n";

/** ok: all well; muted: not known yet; warning and danger: the owner should look. */
export type RowTone = "ok" | "muted" | "warning" | "danger";

/** Which step of the order spoke, first to last. */
export type RowReason = "rule" | "no_fill" | "above_limit" | "cheaper_chain" | "above_comfortable" | "below_fee_minimum" | "unknown" | "ok";

export interface RowStatus {
  reason: RowReason;
  tone: RowTone;
  /** The dot beside the words; null: the alert icon stands there instead. */
  dot: ChipTone | null;
  text: string;
  /** Said quieter after the text: the cost of this buy, a place in the queue, an age. */
  detail: string | null;
  /** The whole line for a screen reader, after the row's name: the dot and the tone are never the only signal. */
  label: string;
  /** Reasons before "unknown": what the "need a look" filter keeps. */
  needsLook: boolean;
}

export interface RowStatusInput {
  chain: ChainKey;
  token: string;
  /** The asset's placement, when it was asked and answered (a row out of sight asks nothing). */
  placement?: Placement | undefined;
  /** The token's liquidity profile at this row's buy, and where its lookup is. */
  profile: LiquidityView | undefined;
  lookup: LookupState;
  /** The row's liquidity advice at the typed batch. */
  advice?: LiquidityAdvice | undefined;
}

/** Rules that say nothing fills at all: said as the market's own status, in danger tone. */
const NO_FILL_RULES: ReadonlySet<string> = new Set(["no_market", "no_sale_back"]);
/** Costs that differ by less than this read the same in the two digits shown. */
const SAME_COST_PCT = 0.005;

const alert = (reason: RowReason, tone: "warning" | "danger", text: string, dot: ChipTone | null = null): RowStatus => ({
  reason,
  tone,
  dot,
  text,
  detail: null,
  label: text,
  needsLook: true,
});

/** 1: the token fails a placement rule, or nothing fills at this buy. */
function failure({ chain, token, placement, profile }: RowStatusInput, model: ChipModel | null, t: Translate): RowStatus | null {
  const mine = placement?.options.find((o) => sameToken(o, { chain, address: token }));
  const own = model ? noFillAdvice(profile, model, t)?.label : undefined;
  if (mine?.state === "fails" && placement) {
    const rule = stateText(
      mine,
      placement.options.find((o) => o.recommended),
      t,
      placement.buyUsd,
    );
    if (rule && NO_FILL_RULES.has(mine.why?.code ?? "")) return alert("no_fill", "danger", own ?? rule, "none");
    if (rule) return alert("rule", "warning", rule);
  }
  return model?.tone === "none" ? alert("no_fill", "danger", own ?? t("liquidity.none"), "none") : null;
}

/** 3: the same issuer's token passes every rule on another chain and costs less there. Another issuer's is another instrument. */
function cheaperChain({ chain, token, placement }: RowStatusInput): ChainKey | null {
  const mine = placement?.options.find((o) => sameToken(o, { chain, address: token }));
  const best = placement?.options.find((o) => o.recommended);
  if (!mine || !best || mine.eligible !== true || best.chain === mine.chain || best.issuer !== mine.issuer) return null;
  if (mine.costPct.total === null || best.costPct.total === null) return null;
  return mine.costPct.total - best.costPct.total < SAME_COST_PCT ? null : best.chain;
}

/** 2 and 4: the liquidity advice, the one that stops the buy before the ones that make it dear. */
function advised(advice: LiquidityAdvice | undefined, urgent: boolean, t: Translate): RowStatus | null {
  if (!advice) return null;
  const buy = sizeText(advice.buyUsd);
  if (urgent) return advice.code === "above_limit" ? alert("above_limit", "warning", t("baskets.editor.cantTake", { buy })) : null;
  if (advice.code === "above_comfortable") return alert("above_comfortable", "warning", t("baskets.editor.costlyAt", { buy }));
  if (advice.code === "below_fee_minimum") return alert("below_fee_minimum", "warning", t("baskets.editor.tooSmall"));
  return null;
}

/** 5 and 6: what the liquidity profile says, a grade with the cost of this buy, or why there is no grade yet. */
function measured(model: ChipModel, profile: LiquidityView | undefined, t: Translate): RowStatus {
  const words = chipText(model, t);
  if (model.muted || model.tone === "closed") {
    const label = words.detail ? `${words.name} · ${words.detail}` : words.name;
    return { reason: "unknown", tone: "muted", dot: model.tone, text: words.name, detail: words.detail, label, needsLook: false };
  }
  const cost = profile?.buyCostPct ?? null;
  const pct = cost === null ? null : formatPct(cost, { digits: cost < 1 ? 2 : 1 });
  return {
    reason: "ok",
    tone: "ok",
    dot: model.tone,
    text: words.name,
    detail: pct,
    label: pct ? t("baskets.editor.costsName", { grade: words.name, pct }) : words.name,
    needsLook: false,
  };
}

/**
 * The row's line, by the order of docs/design/basket-editor.md ("Row status"): a failed rule or no market, a buy the token can't
 * take, the same issuer cheaper on another chain, a dear or too small buy, what isn't known yet, and last "all well" with the grade
 * and this buy's cost. Null while the profile is on its way and nothing above it applies: the cell then shows a skeleton.
 */
export function rowStatus(input: RowStatusInput, t: Translate): RowStatus | null {
  const { profile, lookup, advice } = input;
  // The server has a profile for every token it knows: none after an answer is a question that got no answer.
  const model: ChipModel | null = profile ? chipModel(profile) : lookup === "loading" ? null : { tone: "failed", usd: null, muted: true };
  const failed = failure(input, model, t) ?? advised(advice, true, t);
  if (failed) return failed;
  const chain = cheaperChain(input);
  if (chain) return alert("cheaper_chain", "warning", t("baskets.editor.cheaperOn", { chain: chainShortName(chain) }));
  return advised(advice, false, t) ?? (model ? measured(model, profile, t) : null);
}

/** What "N need a look" counts and keeps: a row whose line warns, and a row at 0%. */
export const needsLook = (status: RowStatus | null, bps: number): boolean => bps === 0 || status?.needsLook === true;
