import { useState } from "react";
import { RotateCwIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { saysStarted } from "@/features/live/toast-mood";
import { useOverview } from "@/hooks/use-overview";
import { useRunNow } from "@/hooks/use-strategies";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";

/** The next look at a buy that failed, when there is one to wait for and the strategy may buy. */
export const pendingRetry = (s: Strategy): string | null => (s.enabled && s.state.retryAt && Date.parse(s.state.retryAt) > Date.now() ? s.state.retryAt : null);

/** The failed buy now instead of then: the same confirmed spend as "Buy now". */
export function TryNow({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const overview = useOverview().data;
  const runNow = useRunNow();
  const [asking, setAsking] = useState(false);
  const live = overview?.tradingMode === "live";
  return (
    <>
      <Button type="button" variant="link" size="sm" className="h-auto p-0" disabled={overview?.killSwitch} onClick={() => setAsking(true)}>
        <RotateCwIcon data-icon="inline-start" aria-hidden="true" />
        {t("strategies.retry.now")}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("strategies.list.spendTitle")}
        description={t(live ? "strategies.list.spendLive" : "strategies.list.spendPaper", { amount: formatUsd(strategy.state.potUsd ?? 0) })}
        confirmLabel={t("strategies.retry.now")}
        variant={live ? "destructive" : "default"}
        pending={runNow.isPending}
        onConfirm={async () => {
          await runNow.mutateAsync(strategy.id);
          saysStarted(strategy.id, t("strategies.list.batchStarted"));
        }}
      />
    </>
  );
}
