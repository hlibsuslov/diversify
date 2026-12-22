/** Pure rules of the pop-up notifications (hooks/use-live-stream.ts). */
import { CHAINS, formatUnits, NATIVE, type Deposit } from "@diversify/shared";
import type { Translate } from "@/lib/i18n";

/** One line for a deposit. A token whose decimals are unknown has no amount: base units are never shown. */
export function depositLine(d: Deposit, t: Translate): string {
  const meta = CHAINS[d.chain];
  const decimals = d.asset === NATIVE ? meta.nativeDecimals : d.decimals;
  if (decimals === null) return t("live.depositUnknown", { chain: meta.name });
  const symbol = d.asset === NATIVE ? meta.nativeSymbol : (d.symbol ?? t("home.recent.token"));
  return t("live.depositLine", { amount: formatUnits(d.amount, decimals), symbol, chain: meta.name });
}
