import { useId, type ComponentProps, type FormEvent } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatInt } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { pageItems } from "./page-items";

interface DataPaginationProps {
  offset: number;
  limit: number;
  /** Rows on the current page. */
  count: number;
  /** Total when the API reports it: the pages are then numbered. Otherwise "has more" is inferred from a full page. */
  total?: number | undefined;
  onChange: (offset: number) => void;
  /** With `onLimitChange`, the page sizes on offer. */
  limits?: readonly number[];
  onLimitChange?: (limit: number) => void;
  className?: string;
}

/** A pager button. `aria-disabled` rather than `disabled`: reaching the first or last page must not drop the focus. */
function PageButton({ off = false, onClick, className, ...props }: ComponentProps<typeof Button> & { off?: boolean }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-disabled={off || undefined}
      onClick={off ? undefined : onClick}
      className={cn("tabular min-w-control-dense px-1.5 aria-disabled:pointer-events-none aria-disabled:opacity-40", className)}
      {...props}
    />
  );
}

/** "Go to page": Enter turns to the number typed, held within the pages there are. */
function PageJump({ pages, onJump }: { pages: number; onJump: (page: number) => void }) {
  const t = useT();
  const id = useId();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const field = e.currentTarget.elements.namedItem("page") as HTMLInputElement;
    const page = Math.trunc(Number(field.value));
    if (field.value.trim() && Number.isFinite(page)) onJump(Math.min(pages, Math.max(1, page)));
    field.value = "";
  }
  return (
    <form onSubmit={submit} className="flex items-center gap-2">
      {/* A phone has one line for these: the labels are said by the placeholder and the range beside them. */}
      <label htmlFor={id} className="whitespace-nowrap max-md:sr-only">
        {t("common.goToPage")}
      </label>
      <Input
        id={id}
        name="page"
        size="sm"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="go"
        placeholder={t("common.pagePlaceholder")}
        className="tabular w-20 text-center text-foreground md:w-16 md:placeholder:text-transparent"
      />
    </form>
  );
}

export function DataPagination({ offset, limit, count, total, onChange, limits, onLimitChange, className }: DataPaginationProps) {
  const t = useT();
  const sizeLabel = useId();
  const hasNext = total !== undefined ? offset + count < total : count >= limit;
  const pages = total !== undefined ? Math.max(1, Math.ceil(total / limit)) : undefined;
  const current = Math.floor(offset / limit) + 1;
  // A list that fits its smallest page has nothing to turn or resize.
  if (offset === 0 && !hasNext && !(onLimitChange && limits && (total ?? count) > Math.min(...limits))) return null;
  const from = count === 0 ? 0 : offset + 1;
  const to = offset + count;
  const toPage = (page: number) => onChange((page - 1) * limit);
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 text-xs md:gap-x-6 text-muted-foreground", className)}>
      <span className="tabular whitespace-nowrap" aria-live="polite">
        {total !== undefined
          ? t("common.pageRange", { from: formatInt(from), to: formatInt(to), total: formatInt(total) })
          : `${formatInt(from)}–${formatInt(to)}`}
      </span>
      <nav aria-label={t("common.pagination")} className="max-md:order-first max-md:basis-full md:ml-auto">
        <ul className="flex items-center justify-center gap-0.5">
          <li>
            <PageButton off={offset === 0} aria-label={t("common.previous")} onClick={() => onChange(Math.max(0, offset - limit))}>
              <ChevronLeftIcon />
            </PageButton>
          </li>
          {pages !== undefined &&
            pageItems(current, pages).map((item) =>
              typeof item === "number" ? (
                <li key={item}>
                  <PageButton
                    variant={item === current ? "secondary" : "ghost"}
                    aria-current={item === current ? "page" : undefined}
                    aria-label={t("common.page", { page: formatInt(item) })}
                    className={cn(item === current && "font-semibold text-foreground")}
                    onClick={() => item !== current && toPage(item)}
                  >
                    {formatInt(item)}
                  </PageButton>
                </li>
              ) : (
                <li key={item} aria-hidden="true" className="w-6 text-center">
                  …
                </li>
              ),
            )}
          <li>
            <PageButton off={!hasNext} aria-label={t("common.next")} onClick={() => onChange(offset + limit)}>
              <ChevronRightIcon />
            </PageButton>
          </li>
        </ul>
      </nav>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-md:ml-auto md:gap-x-6">
        {limits && onLimitChange && (
          <div className="flex items-center gap-2">
            <span id={sizeLabel} className="whitespace-nowrap max-md:sr-only">
              {t("common.perPage")}
            </span>
            <Select value={String(limit)} onValueChange={(v) => onLimitChange(Number(v))}>
              <SelectTrigger size="sm" className="tabular w-[4.5rem] text-foreground md:w-20" aria-labelledby={sizeLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {limits.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        )}
        {pages !== undefined && pages > 7 && <PageJump pages={pages} onJump={toPage} />}
      </div>
    </div>
  );
}
