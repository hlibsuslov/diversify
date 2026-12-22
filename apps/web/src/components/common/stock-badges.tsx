import { TriangleAlertIcon } from "lucide-react";
import type { Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";

/** "Stock" badge with ticker and provider, plus "Halted" when the issuer paused the token. Renders nothing for crypto. */
export function StockBadges({ token, compact = false }: { token: Pick<Token, "assetClass" | "stock">; compact?: boolean }) {
  const t = useT();
  if (token.assetClass !== "stock" || !token.stock) return null;
  const s = token.stock;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="info">{t("status.stock")}</Badge>
      <span className="text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{s.ticker}</span>
        {!compact && <> &middot; {PROVIDER_NAME[s.provider]}</>}
      </span>
      {s.halted && (
        <Badge variant="danger">
          <TriangleAlertIcon data-icon="inline-start" />
          {t("status.halted")}
        </Badge>
      )}
      {s.unlistedSince && <Badge variant="warning">{t("status.unlisted")}</Badge>}
    </span>
  );
}
