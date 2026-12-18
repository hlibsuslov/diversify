import { InfoIcon } from "lucide-react";
import type { Token } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";

/** Summary of a basket's asset classes. */
export function classMix(tokens: Token[]): { stocks: number; crypto: number; mixed: boolean; hasStocks: boolean } {
  const stocks = tokens.filter(isStock).length;
  const crypto = tokens.length - stocks;
  return { stocks, crypto, mixed: stocks > 0 && crypto > 0, hasStocks: stocks > 0 };
}

/** Explains how stock legs behave. Renders nothing for all-crypto baskets. */
export function StockMixNote({ tokens }: { tokens: Token[] }) {
  const t = useT();
  const mix = classMix(tokens);
  if (!mix.hasStocks) return null;
  return mix.mixed ? (
    <Alert variant="info" icon={<InfoIcon />}>
      <AlertDescription>{t("baskets.mix.mixed")}</AlertDescription>
    </Alert>
  ) : (
    <p className="text-xs text-muted-foreground">{t("baskets.mix.stocksOnly")}</p>
  );
}
