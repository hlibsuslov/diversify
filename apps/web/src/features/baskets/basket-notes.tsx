import { CASH, type ChainKey, KEYLESS_SLOW_FROM, keylessBuildSeconds, type Token } from "@diversify/shared";
import { useProviders } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { classMix } from "./stock-mix-note";
import { MAX_ITEMS } from "./use-basket-editor";
import type { WeightRow } from "./weight-math";

/** The basket's tokens on Solana: each is one swap built at Jupiter. */
export const solanaTokens = (chain: ChainKey, rows: readonly WeightRow[]): number =>
  rows.filter((r) => r.token !== "" && r.token !== CASH && (r.chain ?? chain) === "solana").length;

/**
 * What the editor's rail says about the basket as a whole, one short paragraph each: how stock legs buy, a wide basket without a
 * Jupiter key (its Solana buys wait for the keyless limit) and where to change that, and a basket that is full. Nothing to say: nothing drawn.
 */
export function BasketNotes({ chain, rows, tokens }: { chain: ChainKey; rows: readonly WeightRow[]; tokens: Token[] }) {
  const t = useT();
  const jupiter = useProviders().data?.items.find((i) => i.id === "jupiter");
  const mix = classMix(tokens);
  const buys = solanaTokens(chain, rows);
  const notes = [
    mix.hasStocks && t(mix.mixed ? "baskets.mix.mixed" : "baskets.mix.stocksOnly"),
    buys >= KEYLESS_SLOW_FROM && jupiter?.source === "none" && t("baskets.dialog.keylessSlow", { count: buys, seconds: Math.round(keylessBuildSeconds(buys)) }),
    rows.length >= MAX_ITEMS && t("baskets.dialog.full", { max: MAX_ITEMS }),
  ].filter((note): note is string => Boolean(note));
  if (notes.length === 0) return null;
  return (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}
