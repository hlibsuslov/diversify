import { Link } from "react-router";
import { FlaskConicalIcon, ZapIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useSettings } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The most important fact on every screen: are we spending real money? */
export function ModeBadge() {
  const { data } = useSettings();
  const t = useT();
  if (!data) return <Skeleton className="h-9 w-20 rounded-lg" />;
  const live = data.tradingMode === "live";
  return (
    <Link
      to="/settings"
      aria-label={live ? t("mode.liveLabel") : t("mode.paperLabel")}
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold tracking-wider outline-none",
        live
          ? "border-destructive bg-destructive text-destructive-foreground focus-visible:bg-destructive/85"
          : "border-border bg-muted text-foreground focus-visible:bg-accent",
      )}
    >
      {live ? <ZapIcon className="size-3.5" aria-hidden="true" /> : <FlaskConicalIcon className="size-3.5" aria-hidden="true" />}
      {live ? t("mode.live") : t("mode.paper")}
    </Link>
  );
}
