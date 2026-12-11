import { Button } from "@/components/ui/button";
import { formatInt } from "@/lib/format";
import { useT } from "@/lib/i18n";

interface DataPaginationProps {
  offset: number;
  limit: number;
  /** Rows on the current page. */
  count: number;
  /** Total when the API reports it; otherwise "has more" is inferred from a full page. */
  total?: number | undefined;
  onChange: (offset: number) => void;
}

export function DataPagination({ offset, limit, count, total, onChange }: DataPaginationProps) {
  const t = useT();
  const hasNext = total !== undefined ? offset + count < total : count >= limit;
  if (offset === 0 && !hasNext) return null;
  const from = count === 0 ? 0 : offset + 1;
  const to = offset + count;
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
      <span className="tabular-nums">
        {total !== undefined
          ? t("common.pageRange", { from: formatInt(from), to: formatInt(to), total: formatInt(total) })
          : `${formatInt(from)}–${formatInt(to)}`}
      </span>
      <div className="flex items-center gap-1">
        <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          {t("common.previous")}
        </Button>
        <Button variant="outline" size="sm" disabled={!hasNext} onClick={() => onChange(offset + limit)}>
          {t("common.next")}
        </Button>
      </div>
    </div>
  );
}
