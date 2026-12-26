import { ArrowDownIcon, ArrowUpIcon, BadgeCheckIcon, ChevronsUpDownIcon, StarIcon } from "lucide-react";
import { marketFigures, type ChainKey, type MarketFigure, type Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChainBadge } from "@/components/common/chain-badge";
import { MarketValue } from "@/components/common/market-value";
import { StockBadges } from "@/components/common/stock-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { useToggleFavorite } from "@/hooks/use-tokens";
import { useMediaQuery } from "@/hooks/use-media-query";
import { formatAge, formatCompactUsd, formatPct, formatPriceUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import type { TokenPage } from "@/lib/types";
import { AvailabilityCell } from "./availability";
import type { SortDir, SortKey } from "./use-token-filters";

interface SortableHeadProps {
  label: string;
  /** Spoken name when the visible label is a symbol such as "#". */
  name?: string;
  sortKey: SortKey;
  sort: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  className?: string;
  align?: "left" | "right";
}

/** Column header that sorts by its key. The active one is solid with an arrow for its direction, a second click flips it; the others show a faint two-way mark. */
function SortableHead({ label, name, sortKey, sort, dir, onSort, className, align = "right" }: SortableHeadProps) {
  const isActive = sort === sortKey;
  const Icon = isActive ? (dir === "asc" ? ArrowUpIcon : ArrowDownIcon) : ChevronsUpDownIcon;
  return (
    <TableHead className={className} aria-sort={isActive ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <div className={cn("flex", align === "right" && "justify-end")}>
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          aria-label={name}
          className={cn(
            "group/sort inline-flex h-7 items-center gap-1 rounded-md px-1.5 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground",
            align === "right" ? "-mr-1.5 flex-row-reverse" : "-ml-1.5",
            isActive && "font-medium text-foreground",
          )}
        >
          {label}
          <Icon
            className={cn(
              "shrink-0",
              isActive ? "size-3.5" : "size-3 opacity-40 transition-opacity group-hover/sort:opacity-80 group-focus-visible/sort:opacity-80",
            )}
            aria-hidden="true"
          />
        </button>
      </div>
    </TableHead>
  );
}

function Change({ figure, chain }: { figure: MarketFigure; chain: ChainKey }) {
  const value = figure.value;
  return (
    <MarketValue
      figure={figure}
      chain={chain}
      format={(v) => formatPct(v, { sign: true })}
      age="muted"
      className={cn("tabular-nums", value === null ? undefined : value > 0 ? "text-success" : value < 0 ? "text-danger" : "text-muted-foreground")}
    />
  );
}

function FavoriteButton({ token }: { token: Token }) {
  const t = useT();
  const toggle = useToggleFavorite();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-pressed={token.favorite}
      aria-label={t(token.favorite ? "tokens.table.removeFavorite" : "tokens.table.addFavorite", { symbol: token.symbol })}
      onClick={(e) => {
        e.stopPropagation();
        toggle.mutate({ chain: token.chain, address: token.address, favorite: !token.favorite });
      }}
    >
      <StarIcon className={cn(token.favorite && "fill-primary text-primary")} />
    </Button>
  );
}

/** Words, not a colour alone; a token that was never checked has no risk to show. */
function Risk({ risk }: { risk: Token["risk"] }) {
  const t = useT();
  if (!risk || risk.level === "unknown") return <span className="text-muted-foreground">—</span>;
  if (risk.level === "low") return t("tokens.filters.riskLow");
  return <span className={risk.level === "high" ? "text-danger" : "text-warning"}>{t(`tokens.table.riskLevel.${risk.level}`)}</span>;
}

interface TokenTableProps {
  tokens: Token[];
  sort: SortKey;
  dir: SortDir;
  onSort: (key: SortKey) => void;
  onOpen: (token: Token) => void;
  selected: string | null;
  /** What each token's last availability check says, by `chain:address`; a token missing here was never checked. */
  availability: TokenPage["availability"];
}

/** Notes, flags and the rest of a token's check live in its detail view; the table keeps to market numbers. */
export function TokenTable({ tokens, sort, dir, onSort, onOpen, selected, availability }: TokenTableProps) {
  const t = useT();
  const head = { sort, dir, onSort };
  // Columns only a very wide screen has room for. They are not rendered below it, so 500 rows stay as light as they were.
  const wide = useMediaQuery("(min-width: 100rem)");
  const widest = useMediaQuery("(min-width: 125rem)");
  // A market maker fills it (Jupiter's order venue): the pool's size is not the market's.
  const rfq = (key: string) => availability?.[key]?.venue === "jupiter-order";
  return (
    <div className="@container">
      <Table>
        <TableHeader className="[&_th]:h-9 [&_th]:text-xs [&_th]:font-normal [&_th]:text-muted-foreground">
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-10 pr-0">
              <span className="sr-only">{t("tokens.table.favorite")}</span>
            </TableHead>
            <SortableHead label="#" name={t("tokens.table.rank")} sortKey="rank" {...head} align="left" className="hidden w-14 @min-[760px]:table-cell" />
            <SortableHead label={t("tokens.table.token")} sortKey="symbol" {...head} align="left" />
            {wide && (
              <>
                <TableHead>{t("tokens.table.name")}</TableHead>
                <TableHead>{t("tokens.table.issuer")}</TableHead>
              </>
            )}
            <SortableHead label={t("tokens.table.chain")} sortKey="chain" {...head} align="left" className="hidden @min-[820px]:table-cell" />
            <TableHead className="hidden @min-[640px]:table-cell">{t("tokens.table.availability")}</TableHead>
            <SortableHead label={t("tokens.table.price")} sortKey="price" {...head} />
            <SortableHead label={t("tokens.table.change")} sortKey="change24h" {...head} className="hidden @min-[520px]:table-cell" />
            <SortableHead label={t("tokens.table.liquidity")} sortKey="liquidity" {...head} className="hidden @min-[700px]:table-cell" />
            <SortableHead label={t("tokens.table.volume")} sortKey="volume" {...head} className="hidden @min-[700px]:table-cell" />
            <SortableHead label={t("tokens.table.marketCap")} sortKey="marketCap" {...head} className="hidden @min-[940px]:table-cell" />
            <SortableHead label={t("tokens.table.pairAge")} sortKey="pairAge" {...head} className="hidden @min-[1020px]:table-cell" />
            {wide && <TableHead className="pl-8">{t("tokens.table.risk")}</TableHead>}
            {widest && (
              <>
                <TableHead>{t("tokens.table.tags")}</TableHead>
                <SortableHead label={t("tokens.table.updated")} sortKey="updated" {...head} />
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((tk) => {
            const key = `${tk.chain}:${tk.address}`;
            const m = tk.market;
            const f = marketFigures(tk);
            return (
              <TableRow key={key} data-state={selected === key ? "selected" : undefined} className="cursor-pointer" onClick={() => onOpen(tk)}>
                <TableCell className="pr-0">
                  <FavoriteButton token={tk} />
                </TableCell>
                <TableCell className="hidden text-muted-foreground tabular-nums @min-[760px]:table-cell">{tk.rank === null ? "—" : tk.rank}</TableCell>
                <TableCell>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(tk);
                    }}
                    aria-label={t("tokens.table.open", { symbol: tk.symbol, name: tk.name })}
                    className="flex min-w-0 items-center gap-2.5 rounded-sm text-left outline-none focus-visible:bg-accent"
                  >
                    <TokenIcon chain={tk.chain} asset={tk.address} symbol={tk.symbol} size="md" />
                    <span className="flex min-w-0 flex-col leading-tight">
                      <span className="flex items-center gap-1 font-semibold">
                        {tk.symbol}
                        {tk.verified && <BadgeCheckIcon className="size-3.5 text-info" aria-label={t("tokens.table.verified")} />}
                      </span>
                      {!wide && (
                        <span className="max-w-[9rem] truncate text-xs text-muted-foreground @min-[520px]:max-w-[11rem] @min-[940px]:max-w-[14rem]">
                          {tk.name}
                        </span>
                      )}
                      {tk.assetClass === "stock" && (
                        <span className="mt-1">
                          <StockBadges token={tk} compact={wide} />
                        </span>
                      )}
                      <span className="mt-1 flex flex-wrap gap-1 @min-[820px]:hidden">
                        <ChainBadge chain={tk.chain} />
                      </span>
                    </span>
                  </button>
                  {/* As wide as the column is without it. */}
                  <AvailabilityCell token={tk} summary={availability?.[key]} className="mt-1 w-0 min-w-full @min-[640px]:hidden" />
                </TableCell>
                {wide && (
                  <>
                    <TableCell className="text-muted-foreground">
                      <span className="block max-w-[18rem] truncate" title={tk.name}>
                        {tk.name}
                      </span>
                    </TableCell>
                    <TableCell className={cn(!tk.stock && "text-muted-foreground")}>{tk.stock ? PROVIDER_NAME[tk.stock.provider] : "—"}</TableCell>
                  </>
                )}
                <TableCell className="hidden @min-[820px]:table-cell">
                  <ChainBadge chain={tk.chain} />
                </TableCell>
                <TableCell className="hidden @min-[640px]:table-cell">
                  <AvailabilityCell token={tk} summary={availability?.[key]} className="min-w-34 @min-[1020px]:w-48" />
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <MarketValue
                    figure={f.price}
                    chain={tk.chain}
                    format={formatPriceUsd}
                    missing="text"
                    className="whitespace-nowrap @max-[520px]:[&>span:not(.sr-only)]:block"
                  />
                  <span className="block text-xs @min-[520px]:hidden">
                    <Change figure={f.change} chain={tk.chain} />
                  </span>
                </TableCell>
                <TableCell className="hidden text-right @min-[520px]:table-cell">
                  <Change figure={f.change} chain={tk.chain} />
                </TableCell>
                <TableCell
                  className={cn("hidden text-right tabular-nums @min-[700px]:table-cell", isThinLiquidity(tk) && !rfq(key) && "text-warning")}
                  title={rfq(key) ? t("tokens.table.rfqHint") : isThinLiquidity(tk) ? t("pickers.thinLiquidity") : undefined}
                >
                  {formatCompactUsd(m?.liquidityUsd)}
                  {rfq(key) && <span className="block text-xs text-muted-foreground">{t("tokens.table.rfq")}</span>}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums @min-[700px]:table-cell">
                  <MarketValue figure={f.volume} chain={tk.chain} format={formatCompactUsd} age="muted" />
                </TableCell>
                <TableCell className="hidden text-right tabular-nums @min-[940px]:table-cell">
                  <MarketValue figure={f.marketCap} chain={tk.chain} format={formatCompactUsd} className="block" age="muted" />
                  {f.fdvUsd !== null && f.fdvUsd !== f.marketCap.value && (
                    <span className="block text-xs text-muted-foreground">FDV {formatCompactUsd(f.fdvUsd)}</span>
                  )}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums @min-[1020px]:table-cell">{formatAge(m?.pairCreatedAt)}</TableCell>
                {wide && (
                  <TableCell className="pl-8">
                    <Risk risk={tk.risk} />
                  </TableCell>
                )}
                {widest && (
                  <>
                    <TableCell className="text-muted-foreground">
                      <span className="block max-w-[16rem] truncate" title={tk.tags.join(", ")}>
                        {tk.tags.join(", ") || "—"}
                      </span>
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">{timeAgo(tk.updatedAt)}</TableCell>
                  </>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
