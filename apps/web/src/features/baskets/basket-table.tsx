import { useId, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { Link } from "react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { CASH, type Basket } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { ChainIcon } from "@/components/common/chain-icon";
import { RetryLine } from "@/components/common/states";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketActions, type BasketActionHandlers } from "./basket-actions";
import { AssetName, IssueIcon, issueColor } from "./basket-asset";
import { type AssetFact, isWarning } from "./basket-facts";
import { BasketRowDetails } from "./basket-row-details";
import { useBasketFacts } from "./use-basket-facts";
import { segmentColor } from "./weight-bar";

const COLUMNS = "xl:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,8.5rem)_minmax(0,10rem)_4.5rem]";
const COLUMNS_WITH_BUY = "xl:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,8.5rem)_minmax(0,9rem)_5rem_4.5rem]";
/**
 * Assets named under the bar: as many as fit one line with their symbols whole (two, three from 1440 px, four from 1536 px); the
 * rest are a count that opens the row.
 */
const NAMED = [
  { count: 2, item: "", more: "min-[90rem]:hidden" },
  { count: 3, item: "max-[90rem]:hidden", more: "max-[90rem]:hidden 2xl:hidden" },
  { count: 4, item: "max-2xl:hidden", more: "max-2xl:hidden" },
] as const;
/** Strategies named on a row before the rest become a count. */
const LINKED = 2;

const share = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : 1 });

function Bar({ assets, label }: { assets: AssetFact[]; label: string }) {
  // By share, whatever order the names are in: the bar shows proportion.
  const bySize = [...assets].sort((a, b) => b.bps - a.bps);
  return (
    <div className="flex h-2 w-full gap-px overflow-hidden rounded-md" role="img" aria-label={label}>
      {bySize.map((a, i) => (
        <span
          key={`${a.chain}:${a.address}`}
          className={cn(a.issue && isWarning(a.issue) ? "bg-warning" : a.issue && "bg-destructive")}
          style={{ width: `${a.bps / 100}%`, ...(!a.issue && { background: a.address === CASH ? "var(--muted)" : segmentColor(i, bySize.length) }) }}
        />
      ))}
    </div>
  );
}

/** The worst problem in words, on one line, and how many more there are. */
function Problem({ assets, batchUsd, assumed }: { assets: AssetFact[]; batchUsd: number; assumed: boolean }) {
  const t = useT();
  const [worst, ...rest] = assets.filter((a) => a.issue);
  if (!worst?.issue) return null;
  const symbol = worst.symbol || "…";
  const text =
    worst.issue === "halted"
      ? t("baskets.table.halted", { symbol })
      : worst.issue === "no_market"
        ? t("baskets.table.noMarket", { symbol, usd: formatUsd(worst.buyUsd) })
        : worst.issue === "unlisted"
          ? t("baskets.table.unlisted", { symbol })
          : t("baskets.table.costly", { symbol, cost: formatPct(worst.costPct ?? 0, { digits: 1 }), usd: formatUsd(worst.buyUsd) });
  return (
    <p className={cn("flex min-w-0 items-center gap-1.5 text-xs", issueColor(worst.issue))}>
      <IssueIcon issue={worst.issue} />
      {/* A phone wraps it: the reason is worth a second line there. */}
      <span className="xl:truncate">
        {text}
        {rest.length > 0 && ` · ${t("baskets.table.more", { count: rest.length })}`}
        {/* No strategy buys it: the size the check was made for is an assumption, so it is said. */}
        {assumed && worst.issue !== "halted" && worst.issue !== "unlisted" && ` · ${t("baskets.table.checkedFor", { usd: formatUsd(batchUsd) })}`}
      </span>
    </p>
  );
}

interface RowProps extends BasketActionHandlers {
  basket: Basket;
  /** An unsaved draft of this basket is kept in this browser. */
  draft: boolean;
  buyColumn: boolean;
}

function Row({ basket, draft, buyColumn, ...actions }: RowProps) {
  const t = useT();
  const f = useBasketFacts(basket);
  const [open, setOpen] = useState(false);
  const details = useId();
  const used = f.users.length > 0;
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const kind = !f.mix ? null : f.mix.mixed ? t("baskets.card.stocksCrypto") : f.mix.hasStocks ? t("baskets.card.stocks") : t("strategies.cards.crypto");
  const count = t.plural("baskets.table.assets", basket.items.length);
  return (
    <li>
      {/* The name is the row's button, stretched over it; the links and actions sit above it. */}
      <div
        className={cn(
          "relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 px-4 py-4 hover:bg-muted/40",
          buyColumn ? COLUMNS_WITH_BUY : COLUMNS,
        )}
      >
        <div className="flex min-w-0 items-start gap-2">
          <Chevron className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="flex min-w-0 items-center gap-2 font-semibold">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={details}
                onClick={() => setOpen(!open)}
                className="truncate text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring/60 focus-visible:after:ring-inset"
              >
                {basket.name}
              </button>
              {draft && <Badge variant="outline">{t("drafts.badge")}</Badge>}
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              {[basket.sector === basket.name ? kind : basket.sector || kind, count].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>
        <div className="col-span-2 flex min-w-0 flex-col gap-2 xl:col-span-1">
          <Bar assets={f.assets} label={t("baskets.bar.weights", { list: basket.items.map((i) => formatPct(i.weightBps / 100, { digits: 1 })).join(", ") })} />
          <p className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs xl:flex-nowrap">
            {f.assets.slice(0, 4).map((a, i) => (
              <span key={`${a.chain}:${a.address}`} className={cn("inline-flex min-w-0 items-center gap-1.5", NAMED[Math.max(0, i - 1)]?.item)}>
                <AssetName asset={a} />
                <span className="text-muted-foreground tabular-nums">{share(a.bps)}</span>
              </span>
            ))}
            {NAMED.map(
              (n) =>
                f.assets.length > n.count && (
                  <span key={n.count} className={cn("shrink-0 text-muted-foreground", n.more)}>
                    {t("baskets.table.more", { count: f.assets.length - n.count })}
                  </span>
                ),
            )}
          </p>
          <Problem assets={f.assets} batchUsd={f.batchUsd} assumed={f.usersKnown && !used} />
          {f.failed && <RetryLine className="relative z-10 self-start" text={t("baskets.table.failed")} onRetry={f.retry} />}
        </div>
        <ul className="col-span-2 flex flex-wrap gap-x-4 gap-y-1 text-sm xl:col-span-1 xl:flex-col" aria-label={t("baskets.table.chains")}>
          {f.shares.map((s) => (
            <li key={s.chain} className="flex items-center gap-1.5 whitespace-nowrap">
              <ChainIcon chain={s.chain} size={14} />
              {chainShortName(s.chain)}
              {f.shares.length > 1 && <span className="text-muted-foreground tabular-nums">{share(s.bps)}</span>}
            </li>
          ))}
        </ul>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm xl:col-span-1 xl:flex-col xl:items-start">
          <span className="sr-only">{t("baskets.table.usedBy")}</span>
          {f.users.slice(0, LINKED).map((s) => (
            <Link
              key={s.id}
              to={`/strategies?edit=${encodeURIComponent(s.id)}`}
              className="relative z-10 max-w-full truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              {s.name}
            </Link>
          ))}
          {f.users.length > LINKED && <span className="text-muted-foreground">{t("baskets.table.more", { count: f.users.length - LINKED })}</span>}
          {f.usersKnown && !used && <span className="text-muted-foreground">{t("baskets.table.noStrategy")}</span>}
        </div>
        {buyColumn && (
          <div className="hidden text-right text-sm tabular-nums xl:block">
            {used && (
              <>
                <span className="sr-only">{t("baskets.table.typicalBuy")} </span>
                {formatUsd(f.batchUsd)}
              </>
            )}
          </div>
        )}
        <div className="relative z-10 col-start-2 row-start-1 justify-self-end xl:col-start-auto xl:row-start-auto">
          <BasketActions basket={basket} {...actions} />
        </div>
      </div>
      <div id={details} hidden={!open} className="border-t bg-muted/20 px-4 py-2 xl:pl-10">
        {open && (
          <BasketRowDetails
            assets={f.assets}
            chains={f.shares.length > 1}
            failed={f.costsFailed}
            buyHead={used ? t("baskets.table.perBuy") : t("baskets.table.atBuy", { usd: formatUsd(f.batchUsd) })}
          />
        )}
      </div>
    </li>
  );
}

interface TableProps extends BasketActionHandlers {
  baskets: Basket[];
  drafts: ReadonlySet<string>;
  buyColumn: boolean;
}

/** One row per basket, in columns that line up, so baskets compare; a row opens to every asset. */
export function BasketTable({ baskets, ...rest }: TableProps) {
  // A very wide screen lists them in two tables side by side, read down then across, so a row is never stretched thin.
  const wide = useMediaQuery("(min-width: 2200px)");
  const half = Math.ceil(baskets.length / 2);
  if (!wide || baskets.length < 4) return <BasketList baskets={baskets} {...rest} />;
  return (
    <div className="grid grid-cols-2 items-start gap-6">
      <BasketList baskets={baskets.slice(0, half)} {...rest} />
      <BasketList baskets={baskets.slice(half)} {...rest} />
    </div>
  );
}

function BasketList({ baskets, drafts, buyColumn, ...actions }: TableProps) {
  const t = useT();
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div aria-hidden="true" className={cn("hidden gap-x-6 border-b px-4 py-2 text-xs text-muted-foreground xl:grid", buyColumn ? COLUMNS_WITH_BUY : COLUMNS)}>
        <span className="pl-6">{t("baskets.table.basket")}</span>
        <span>{t("baskets.table.contents")}</span>
        <span>{t("baskets.table.chains")}</span>
        <span>{t("baskets.table.usedBy")}</span>
        {buyColumn && <span className="text-right">{t("baskets.table.typicalBuy")}</span>}
      </div>
      <ul className="divide-y">
        {baskets.map((b) => (
          <Row key={b.id} basket={b} draft={drafts.has(b.id)} buyColumn={buyColumn} {...actions} />
        ))}
      </ul>
    </div>
  );
}
