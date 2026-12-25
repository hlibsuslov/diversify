import { CASH, type ChainKey, KEYLESS_SLOW_FROM, keylessBuildSeconds, type Token } from "@diversify/shared";
import { useProviders } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { StockMixNote } from "./stock-mix-note";
import type { WeightRow } from "./weight-math";

/** The basket's tokens on Solana: each is one swap built at Jupiter. */
export const solanaTokens = (chain: ChainKey, rows: readonly WeightRow[]): number =>
  rows.filter((r) => r.token !== "" && r.token !== CASH && (r.chain ?? chain) === "solana").length;

/** A wide basket without a Jupiter key: its Solana buys wait for the keyless limit. One line, and where to change it. */
function JupiterPaceNote({ buys }: { buys: number }) {
  const t = useT();
  const jupiter = useProviders().data?.items.find((i) => i.id === "jupiter");
  if (buys < KEYLESS_SLOW_FROM || !jupiter || jupiter.source !== "none") return null;
  return <p className="text-xs text-muted-foreground">{t("baskets.dialog.keylessSlow", { count: buys, seconds: Math.round(keylessBuildSeconds(buys)) })}</p>;
}

/** What the editor says about the basket as a whole, under its rows. */
export function BasketNotes({ chain, rows, tokens }: { chain: ChainKey; rows: readonly WeightRow[]; tokens: Token[] }) {
  return (
    <>
      <StockMixNote tokens={tokens} />
      <JupiterPaceNote buys={solanaTokens(chain, rows)} />
    </>
  );
}
