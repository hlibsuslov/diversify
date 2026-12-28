import { RotateCwIcon } from "lucide-react";
import { Notice } from "@/components/common/notice";
import { pendingRetry, TryNow } from "@/features/strategies/try-now";
import { useStrategies } from "@/hooks/use-strategies";
import { timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";

/** A buy that didn't go through waits for its next try: said on Home, with the way to do it now. */
export function RetryNotice() {
  const t = useT();
  const strategies = useStrategies().data ?? [];
  return strategies.flatMap((s) => {
    const at = pendingRetry(s);
    if (!at) return [];
    return [
      <Notice
        key={s.id}
        role="status"
        icon={RotateCwIcon}
        title={s.name}
        detail={t("strategies.retry.next", { when: timeUntil(at) })}
        actions={<TryNow strategy={s} />}
      />,
    ];
  });
}
