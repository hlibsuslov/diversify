import { useRef, useState } from "react";
import { ListPlusIcon, StarIcon } from "lucide-react";
import { marketFigures } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { Surface } from "@/components/common/section";
import { TokenIcon } from "@/components/common/token-icon";
import { MarketValue } from "@/components/common/market-value";
import { dash, formatCompactUsd, formatPriceUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { useWatchlist, watchTokenKey } from "@/hooks/use-watchlist";
import { useTokenLookups, type TokenLookup } from "./use-token-lookups";
import { WatchlistEditor } from "./watchlist-editor";
import { PriceChange, Widget, WidgetEmpty, WidgetLoading } from "./widget-parts";

function Figure({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="hidden w-28 shrink-0 text-right @xl:block">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm tabular-nums">{value}</p>
    </div>
  );
}

function WatchRow({ lookup }: { lookup: TokenLookup }) {
  const t = useT();
  const { ref, token, pending } = lookup;
  const f = token ? marketFigures(token) : null;
  return (
    <li className="flex items-center gap-3.5 px-5 py-3.5 sm:px-6">
      <span className="relative shrink-0">
        <TokenIcon chain={ref.chain} asset={ref.address} symbol={token?.symbol} size="lg" />
        <ChainIcon chain={ref.chain} size={14} className="absolute -right-1 -bottom-1 rounded-full bg-card ring-2 ring-card" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {token ? (
          <>
            <p className="truncate text-base font-semibold">{token.symbol}</p>
            <p className="truncate text-sm text-muted-foreground">{token.name}</p>
          </>
        ) : pending ? (
          <>
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-4 w-28" />
          </>
        ) : (
          <>
            <p className="truncate font-mono text-sm">{shortMiddle(ref.address, 6, 4)}</p>
            <p className="text-sm text-muted-foreground">{t("home.watch.noData")}</p>
          </>
        )}
      </div>
      <Figure label={t("home.watch.marketCap")} value={f ? <MarketValue figure={f.marketCap} chain={ref.chain} format={formatCompactUsd} /> : dash} />
      <Figure label={t("home.watch.volume24h")} value={f ? <MarketValue figure={f.volume} chain={ref.chain} format={formatCompactUsd} /> : dash} />
      <div className="flex w-24 shrink-0 flex-col items-end gap-0.5 text-right">
        {pending ? (
          <Skeleton className="h-5 w-16" />
        ) : (
          <p className="text-base font-semibold tabular-nums">
            {f ? <MarketValue figure={f.price} chain={ref.chain} format={formatPriceUsd} missing="text" /> : dash}
          </p>
        )}
        {!pending && <PriceChange pct={f?.change.value} />}
      </div>
    </li>
  );
}

/** Prices of the tokens the owner follows, read from the token catalog the server already keeps. */
export function Watchlist() {
  const t = useT();
  const list = useWatchlist();
  const tokens = list.data?.tokens ?? [];
  const lookups = useTokenLookups(tokens);
  const [editing, setEditing] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  // The dialog has no Radix trigger, so give focus back to the button that opened it.
  const onOpenChange = (open: boolean) => {
    setEditing(open);
    if (!open) requestAnimationFrame(() => opener.current?.focus());
  };

  return (
    <>
      <Widget
        id="home-w-watchlist"
        title={t("home.widget.watchlist.name")}
        action={
          tokens.length > 0 && (
            <Button ref={opener} variant="ghost" size="lg" onClick={() => setEditing(true)}>
              <ListPlusIcon data-icon="inline-start" />
              {t("home.watch.edit")}
            </Button>
          )
        }
      >
        {list.data === undefined ? (
          list.isError ? (
            <WidgetEmpty
              icon={StarIcon}
              title={t("home.watch.loadFailed")}
              action={
                <Button size="lg" variant="outline" onClick={() => void list.refetch()}>
                  {t("common.tryAgain")}
                </Button>
              }
            />
          ) : (
            <WidgetLoading label={t("home.watch.loading")} />
          )
        ) : tokens.length === 0 ? (
          <WidgetEmpty
            icon={StarIcon}
            title={t("home.watch.emptyTitle")}
            description={t("home.watch.emptyDesc")}
            action={
              <Button ref={opener} size="lg" onClick={() => setEditing(true)}>
                <ListPlusIcon data-icon="inline-start" />
                {t("home.watch.add")}
              </Button>
            }
          />
        ) : (
          <Surface className="overflow-hidden">
            <ul className="divide-y divide-border/70">
              {lookups.map((l) => (
                <WatchRow key={watchTokenKey(l.ref)} lookup={l} />
              ))}
            </ul>
          </Surface>
        )}
      </Widget>
      {editing && <WatchlistEditor onOpenChange={onOpenChange} lookups={lookups} />}
    </>
  );
}
