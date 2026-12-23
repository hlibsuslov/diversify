import { Fragment, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, CircleDollarSignIcon } from "lucide-react";
import type { Portfolio, PortfolioKind } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead, Surface } from "@/components/common/section";
import { TokenIcon } from "@/components/common/token-icon";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PortfolioScope } from "@/hooks/use-portfolio";
import { chainName } from "@/lib/chains";
import { formatPct, formatPriceUsd, formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AssetDetail } from "./asset-detail";
import { type AssetRow, kindsOf, signedUsd, type Sort, type SortKey, sortRows, toneOf } from "./portfolio-model";

const COLUMNS = 6;

function SortHead({ column, label, sort, onSort }: { column: SortKey; label: MessageKey; sort: Sort; onSort: (s: Sort) => void }) {
  const t = useT();
  const active = sort.key === column;
  const Arrow = active && !sort.desc ? ArrowUpIcon : ArrowDownIcon;
  return (
    <button
      type="button"
      onClick={() => onSort({ key: column, desc: active ? !sort.desc : true })}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm align-middle outline-none hover:text-foreground focus-visible:underline",
        active ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {active && <Arrow className="size-3.5" aria-hidden="true" />}
      {t(label)}
    </button>
  );
}

const ariaSort = (sort: Sort, ...keys: SortKey[]) => (keys.includes(sort.key) ? (sort.desc ? "descending" : "ascending") : undefined);

function AssetLine({ row, open, onToggle }: { row: AssetRow; open: boolean; onToggle: () => void }) {
  const t = useT();
  const { asset } = row;
  const first = asset.tokens[0];
  const chains = [...new Set(asset.tokens.map((x) => x.chain))];
  const cash = asset.kind === "cash";
  const symbol = cash ? t("portfolio.kinds.cash") : asset.symbol;
  return (
    <TableRow className="cursor-pointer" onClick={onToggle}>
      <TableCell className="py-3 pl-5 max-sm:pl-3">
        <div className="flex items-center gap-3 max-sm:gap-2">
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(open ? "portfolio.hideAsset" : "portfolio.showAsset", { symbol })}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className="-m-1 rounded-md p-1 max-sm:sr-only text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronRightIcon className={cn("size-4 transition-transform", open && "rotate-90")} aria-hidden="true" />
          </button>
          {cash ? (
            <span aria-hidden="true" className="flex size-8 shrink-0 max-sm:hidden items-center justify-center rounded-full bg-muted text-muted-foreground">
              <CircleDollarSignIcon className="size-4" />
            </span>
          ) : (
            first && <TokenIcon chain={first.chain} asset={first.address} symbol={asset.symbol} size="lg" />
          )}
          <div className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1.5 font-medium">
              {symbol}
              {!cash && chains.map((c) => <ChainIcon key={c} chain={c} size={12} />)}
              {!cash && <span className="sr-only">{chains.map(chainName).join(", ")}</span>}
            </span>
            {!cash && <span className="max-w-40 truncate text-xs text-muted-foreground max-sm:max-w-16">{asset.name}</span>}
          </div>
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums max-md:hidden">{formatPct(row.share, { digits: 1 })}</TableCell>
      <TableCell className="text-right tabular-nums max-md:hidden">{formatUsd(row.investedUsd)}</TableCell>
      <TableCell className="text-right tabular-nums max-md:hidden">
        <div className="flex flex-col">
          <span>{formatPriceUsd(row.priceUsd)}</span>
          {row.avgUsd !== null && <span className="text-xs text-muted-foreground">{formatPriceUsd(row.avgUsd)}</span>}
        </div>
      </TableCell>
      <TableCell className="text-right font-medium tabular-nums">{formatUsd(row.valueUsd)}</TableCell>
      <TableCell className={cn("pr-5 text-right tabular-nums max-sm:pr-3", toneOf(row.pnlUsd))}>
        {cash ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <div className="flex flex-col">
            <span className="font-medium">{signedUsd(row.pnlUsd)}</span>
            <span className="text-xs">{formatPct(row.pnlPct, { sign: true, digits: 1 })}</span>
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}

/** Every asset ever bought, one row whatever issuer and chain it was bought on; a row opens into its price, buys and places. */
export function AssetTable({ rows, portfolio, scope }: { rows: AssetRow[]; portfolio: Portfolio; scope: PortfolioScope }) {
  const t = useT();
  const [kind, setKind] = useState<PortfolioKind | "all">("all");
  const [sort, setSort] = useState<Sort>({ key: "value", desc: true });
  const [open, setOpen] = useState<string | null>(null);
  const kinds = kindsOf(portfolio.assets);
  // A kind that is gone after another strategy was picked filters nothing.
  const shownKind = kind !== "all" && kinds.includes(kind) ? kind : "all";
  const shown = sortRows(shownKind === "all" ? rows : rows.filter((r) => r.asset.kind === shownKind), sort);

  return (
    <section aria-labelledby="portfolio-assets" className="flex min-w-0 flex-col gap-4">
      <SectionHead
        id="portfolio-assets"
        title={t("portfolio.assets")}
        className="flex-wrap"
        action={
          kinds.length > 1 ? (
            <SegmentedControl
              size="sm"
              value={shownKind}
              onValueChange={(v) => setKind(v as PortfolioKind | "all")}
              aria-label={t("portfolio.kindLabel")}
              className="max-w-full overflow-x-auto"
            >
              <SegmentedControlItem value="all" className="flex-none">
                {t("portfolio.kinds.all")}
              </SegmentedControlItem>
              {kinds.map((k) => (
                <SegmentedControlItem key={k} value={k} className="flex-none">
                  {t(`portfolio.kinds.${k}`)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          ) : undefined
        }
      />
      <Surface className="overflow-hidden">
        <Table>
          <TableHeader className="max-sm:text-xs">
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5 text-muted-foreground max-sm:pl-3">{t("portfolio.asset")}</TableHead>
              <TableHead className="text-right text-muted-foreground max-md:hidden">{t("portfolio.share")}</TableHead>
              <TableHead className="text-right max-md:hidden" aria-sort={ariaSort(sort, "putIn")}>
                <SortHead column="putIn" label="portfolio.putIn" sort={sort} onSort={setSort} />
              </TableHead>
              <TableHead className="text-right text-muted-foreground max-md:hidden">{t("portfolio.priceAndAverage")}</TableHead>
              <TableHead className="text-right" aria-sort={ariaSort(sort, "value")}>
                <SortHead column="value" label="portfolio.worth" sort={sort} onSort={setSort} />
              </TableHead>
              <TableHead className="pr-5 text-right max-sm:pr-3" aria-sort={ariaSort(sort, "profit", "profitPct")}>
                <span className="inline-flex items-center gap-2 align-middle">
                  <SortHead column="profit" label="portfolio.profit" sort={sort} onSort={setSort} />
                  <span className="max-sm:hidden">
                    <SortHead column="profitPct" label="portfolio.pct" sort={sort} onSort={setSort} />
                  </span>
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((row) => {
              const isOpen = open === row.asset.id;
              return (
                <Fragment key={row.asset.id}>
                  <AssetLine row={row} open={isOpen} onToggle={() => setOpen(isOpen ? null : row.asset.id)} />
                  {isOpen && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={COLUMNS} className="bg-muted/30 p-5 whitespace-normal max-sm:p-3">
                        <AssetDetail row={row} portfolio={portfolio} scope={scope} />
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </Surface>
    </section>
  );
}
