import { Link } from "react-router";
import { ShieldIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useVault } from "@/hooks/use-vault";
import { useT } from "@/lib/i18n";

/** Security stays a quiet line: how the keys are protected, and a way in. No card, no color unless something needs attention. */
export function SecuritySummary() {
  const t = useT();
  const { data: v, isPending } = useVault();
  return (
    <section aria-labelledby="wallets-security" className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-border/70 pt-8">
      <ShieldIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="wallets-security" className="text-base font-semibold">
          {t("wallets.summary.title")}
        </h2>
        {isPending ? (
          <Skeleton className="h-5 w-48" role="status" aria-label={t("wallets.summary.loading")} />
        ) : v ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {!v.hasSeed ? (
              <Badge variant="warning">{t("wallets.summary.noPhrase")}</Badge>
            ) : v.seedBackedUp ? (
              <span>{t("wallets.summary.backedUp")}</span>
            ) : (
              <Badge variant="warning">{t("wallets.summary.notBackedUp")}</Badge>
            )}
            <span aria-hidden="true">·</span>
            <span>{v.unlocked ? t("wallets.summary.unlocked") : t("wallets.summary.locked")}</span>
          </p>
        ) : null}
      </div>
      <Button asChild variant="ghost" size="lg" className="ms-auto">
        <Link to="/wallets/security">{t("wallets.summary.manage")}</Link>
      </Button>
    </section>
  );
}
