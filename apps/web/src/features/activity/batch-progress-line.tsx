import { CHAINS, type BatchProgress, type ChainKey } from "@diversify/shared";
import { useNow } from "@/hooks/use-market";
import { timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useSymbol } from "./feed-parts";

/** Minutes and hours since the batch started (to its end once it is over). */
function elapsedParts(startedAt: string, finishedAt: string | null, now: Date): { h: number; m: number } {
  const ms = Math.max(0, (finishedAt ? Date.parse(finishedAt) : now.getTime()) - Date.parse(startedAt));
  const minutes = Math.floor(ms / 60_000);
  return { h: Math.floor(minutes / 60), m: minutes % 60 };
}

/** Whether a batch's row shows its progress: while anything of it is open, or it still waits (a thin token's next slice). */
export const showsProgress = (p: BatchProgress | undefined): p is BatchProgress => p !== undefined && (p.finishedAt === null || p.wait !== null);

/** One quiet line under a running batch: a thin bar of what is settled, then "7 of 20 bought · 3 min · what it waits for". */
export function BatchProgressLine({ chain, progress }: { chain: ChainKey; progress: BatchProgress }) {
  const t = useT();
  const now = useNow(15_000);
  const symbol = useSymbol(chain, progress.wait?.token ?? null);
  const settled = progress.total > 0 ? ((progress.bought + progress.notBought) / progress.total) * 100 : 100;
  const { h, m } = elapsedParts(progress.startedAt, progress.finishedAt, now);
  const elapsed = h > 0 ? t("activity.progress.hours", { h, m }) : m > 0 ? t("activity.progress.minutes", { n: m }) : t("activity.progress.underMinute");
  const wait = progress.wait;
  const why = wait
    ? t(`activity.progress.wait.${wait.reason}`, {
        symbol: symbol ?? (wait.token === null ? CHAINS[chain].nativeSymbol : "—"),
        coin: CHAINS[chain].nativeSymbol,
        in: timeUntil(wait.until, now.getTime()),
      })
    : null;
  return (
    <span className="mt-2 ml-13 flex min-w-0 flex-col gap-1.5" data-testid="batch-progress">
      {/* Spans, not the Progress primitive's divs: the line sits inside the row's button, which takes phrasing content only. */}
      <span
        role="progressbar"
        aria-label={t("activity.progress.label")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(settled)}
        className="block h-0.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <span className="block h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${settled}%` }} />
      </span>
      {/* A phone gives the reason its own line rather than cut it off. */}
      <span className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground">
        <span className="shrink-0 tabular-nums">{t("activity.progress.bought", { bought: progress.bought, total: progress.total })}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0 tabular-nums">{elapsed}</span>
        {why && (
          <>
            <span aria-hidden="true" className="max-sm:hidden">
              ·
            </span>
            <span className="min-w-0 text-foreground/80 max-sm:basis-full sm:truncate">{why}</span>
          </>
        )}
      </span>
    </span>
  );
}
