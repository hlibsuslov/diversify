import { CASH, type SplitPreview, type Strategy } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ErrorState } from "@/components/common/states";
import { TokenIcon } from "@/components/common/token-icon";
import { useNextSplit } from "@/hooks/use-strategies";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { type Translate, useT } from "@/lib/i18n";
import { InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { catchUpPreset } from "./strategy-draft";

type Row = SplitPreview["rows"][number];

const pct = (bps: number) => formatPct(bps / 100, { digits: 0 });

function symbolOf(row: Row, t: Translate): string {
  if (row.token === CASH) return t("strategies.holdings.stablecoins");
  return row.symbol ?? shortMiddle(row.token);
}

/** "LINK 45%, UNI 18%, …": the tokens the next batch buys, largest share first. */
export function splitText(rows: Row[], t: Translate, max = 4): string {
  const bought = rows.filter((r) => r.nextShareBps > 0).sort((a, b) => b.nextShareBps - a.nextShareBps);
  const shown = bought.slice(0, max).map((r) => `${symbolOf(r, t)} ${pct(r.nextShareBps)}`);
  return bought.length > max ? `${shown.join(", ")}, …` : shown.join(", ");
}

/** "gently", or "45%" for a speed that is not one of the presets. */
export function speedWord(bps: number, t: Translate): string {
  const preset = catchUpPreset(bps);
  return preset ? t(`strategies.batch.preset.${preset}`).toLowerCase() : pct(bps);
}

/** "On target after about 12 more buys ($180)." or why not. Null when nothing is held yet. */
export function onTargetText(p: SplitPreview, t: Translate): string | null {
  if (p.heldUsd <= 0) return null;
  if (p.batchesToTarget === 0) return t("strategies.holdings.onTargetNow");
  if (p.batchesToTarget === null) return p.batchUsd === null ? null : t("strategies.holdings.notOnTarget");
  return t.plural("strategies.holdings.onTargetIn", p.batchesToTarget, { amount: formatUsd(p.batchesToTarget * (p.batchUsd ?? 0)) });
}

/** The note of a row: where it stands against its target and what the next buys do about it. */
function noteOf(row: Row, catchUpBps: number, t: Translate): string {
  if (row.status === null) return "—";
  if (catchUpBps === 0 && row.status === "under") return t("strategies.holdings.underOff");
  if (catchUpBps === 0 && row.status === "over") return t("strategies.holdings.overOff");
  return t(`strategies.holdings.status.${row.status}`);
}

const NOTE_TONE = { on_target: "success", under: "info", over: "neutral", removed: "neutral" } as const;

/** "Next buy: $15 → LINK 45%, UNI 18%, … (catch-up: gently)" and how far the holdings are from the targets. */
function NextBuyText({ preview }: { preview: SplitPreview }) {
  const t = useT();
  const split = splitText(preview.rows, t);
  const target = onTargetText(preview, t);
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <p className="tabular-nums">
        <span className="font-medium">
          {preview.batchUsd === null
            ? t("strategies.holdings.nextLineNoAmount", { split })
            : t("strategies.holdings.nextLine", { amount: formatUsd(preview.batchUsd), split })}
        </span>{" "}
        <span className="text-muted-foreground">{t("strategies.holdings.speed", { speed: speedWord(preview.catchUpBps, t) })}</span>
      </p>
      {preview.heldUsd <= 0 ? (
        <p className="text-muted-foreground">{t("strategies.holdings.nothingHeld")}</p>
      ) : (
        target && <p className="text-muted-foreground">{target}</p>
      )}
    </div>
  );
}

/** The next buy in one line, for the strategy overview. Nothing while it loads or when it can't be worked out. */
export function NextBuyLine({ strategy }: { strategy: Strategy }) {
  const q = useNextSplit(strategy.id);
  if (!q.data) return null;
  return (
    <div className="border-t pt-3">
      <NextBuyText preview={q.data} />
    </div>
  );
}

/**
 * What this strategy holds against the basket's targets and what the next buy does about it: Token / Target / Now /
 * Next buy / Note. Read from the engine's own split, so it is what the scheduler would do with the next batch.
 */
export function HoldingsTable({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const q = useNextSplit(strategy.id);
  if (q.isPending)
    return (
      <div role="status" aria-label={t("strategies.holdings.loading")} className="flex flex-col gap-2">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  return (
    <div className="flex flex-col gap-3">
      <NextBuyText preview={p} />
      <Table aria-describedby="holdings-explain">
        <TableHeader>
          <TableRow>
            <TableHead>{t("strategies.holdings.token")}</TableHead>
            <TableHead className="text-right">{t("strategies.holdings.target")}</TableHead>
            <TableHead className="text-right">
              <span className="inline-flex items-center gap-1">
                {t("strategies.holdings.now")}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label={t("strategies.holdings.explainLabel")}
                      className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent"
                    >
                      <InfoIcon className="size-3.5" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent id="holdings-explain" className="max-w-64 text-left leading-snug">
                    {t("strategies.holdings.explain")}
                  </TooltipContent>
                </Tooltip>
              </span>
            </TableHead>
            <TableHead className="text-right">{t("strategies.holdings.nextBuy")}</TableHead>
            <TableHead>{t("strategies.holdings.note")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {p.rows.map((row) => (
            <TableRow key={row.token} data-removed={row.inBasket ? undefined : "true"}>
              <TableCell>
                <span className="flex items-center gap-2 font-medium">
                  <TokenIcon chain={strategy.chain} asset={row.token} symbol={row.symbol} size="sm" className={cn(!row.inBasket && "opacity-70")} />
                  <span className="flex flex-col">
                    {symbolOf(row, t)}
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">{formatUsd(row.valueUsd)}</span>
                  </span>
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{pct(row.targetWeightBps)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {row.currentWeightBps === null ? "—" : formatPct(row.currentWeightBps / 100, { digits: 1 })}
              </TableCell>
              <TableCell className="text-right font-medium tabular-nums">{row.nextShareBps > 0 ? pct(row.nextShareBps) : "—"}</TableCell>
              <TableCell>
                {row.status === null ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <Badge variant={NOTE_TONE[row.status]}>{noteOf(row, p.catchUpBps, t)}</Badge>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {strategy.allocation.mode === "rotation" && <p className="text-xs text-muted-foreground">{t("strategies.holdings.rotation")}</p>}
    </div>
  );
}
