import { TRUSTED_RANK_MAX, type Token } from "@diversify/shared";
import type { Translate } from "@/lib/i18n";
import { isThinLiquidity } from "@/lib/token-check";

export interface TokenRisks {
  halted: boolean;
  unlisted: boolean;
  /** Crypto outside the top N (mainnets only: a testnet ranks nothing). */
  unranked: boolean;
  /** Its pools are small. */
  thin: boolean;
}

/** The warnings that change a decision, by the rules every list uses. */
export function tokenRisks(token: Token, ranked: boolean): TokenRisks {
  const stock = token.assetClass === "stock" ? token.stock : null;
  return {
    halted: Boolean(stock?.halted),
    unlisted: Boolean(stock?.unlistedSince),
    unranked: ranked && token.assetClass === "crypto" && token.rank === null,
    thin: isThinLiquidity(token),
  };
}

/** The same warnings in words, for a place with room for them. */
export function riskTexts(risks: TokenRisks, notes: readonly string[], t: Translate): string[] {
  return [
    risks.halted && t("status.halted"),
    risks.unlisted && t("status.unlisted"),
    risks.unranked && t("pickers.notTop", { n: TRUSTED_RANK_MAX }),
    risks.thin && t("pickers.thinLiquidity"),
    notes.length > 0 && t("pickers.notes", { list: notes.join(", ") }),
  ].filter((x): x is string => Boolean(x));
}
