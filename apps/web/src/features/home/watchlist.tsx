import { useRef, useState } from "react";
import { ListPlusIcon, StarIcon, XIcon } from "lucide-react";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon, ChainLabel } from "@/components/common/chain-icon";
import { Modal } from "@/components/common/modal";
import { Surface } from "@/components/common/section";
import { TokenIcon } from "@/components/common/token-icon";
import { TokenPicker } from "@/components/common/token-picker";
import { formatCompactUsd, formatPriceUsd, shortMiddle } from "@/lib/format";
import { MAINNET_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { MAX_WATCHED, unwatchToken, useWatchlist, watchToken } from "./layout";
import { useTokenLookups, type TokenLookup } from "./use-token-lookups";
import { PriceChange, Widget, WidgetEmpty } from "./widget-parts";

const CHAIN_CHOICES = MAINNET_KEYS.filter((k) => CHAINS[k].kind !== "mock");

function Figure({ label, value }: { label: string; value: string }) {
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
  const market = token?.market;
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
      <Figure label={t("home.watch.marketCap")} value={formatCompactUsd(market?.marketCapUsd)} />
      <Figure label={t("home.watch.volume24h")} value={formatCompactUsd(market?.volume24hUsd)} />
      <div className="flex w-24 shrink-0 flex-col items-end gap-0.5 text-right">
        {pending ? <Skeleton className="h-5 w-16" /> : <p className="text-base font-semibold tabular-nums">{formatPriceUsd(market?.priceUsd)}</p>}
        {!pending && <PriceChange pct={market?.priceChange24hPct} />}
      </div>
    </li>
  );
}

/** Pick the tokens to follow: a network, then the same searchable catalog picker used for strategies. */
function WatchlistEditor({ open, onOpenChange, lookups }: { open: boolean; onOpenChange: (open: boolean) => void; lookups: TokenLookup[] }) {
  const t = useT();
  const [chain, setChain] = useState<ChainKey>(CHAIN_CHOICES[0] ?? "ethereum");
  const full = lookups.length >= MAX_WATCHED;
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("home.watch.editTitle")}
      description={t("home.watch.editDesc", { max: MAX_WATCHED })}
      size="sm"
      bodyClassName="p-5"
      footer={<Button onClick={() => onOpenChange(false)}>{t("home.watch.done")}</Button>}
    >
      <div className="flex flex-col gap-6">
        <section aria-labelledby="watch-following" className="flex flex-col gap-2">
          <h3 id="watch-following" className="text-sm font-semibold">
            {t("home.watch.following")}
          </h3>
          {lookups.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("home.watch.noneYet")}</p>
          ) : (
            <ul className="divide-y divide-border/70 rounded-xl ring-1 ring-foreground/10">
              {lookups.map(({ ref, token }) => (
                <li key={`${ref.chain}:${ref.address}`} className="flex items-center gap-3 py-1.5 pr-1.5 pl-3">
                  <TokenIcon chain={ref.chain} asset={ref.address} symbol={token?.symbol} size="md" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{token?.symbol ?? shortMiddle(ref.address, 6, 4)}</span>
                  <ChainIcon chain={ref.chain} size={16} />
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("home.watch.remove", { symbol: token?.symbol ?? shortMiddle(ref.address, 6, 4) })}
                    onClick={() => unwatchToken(ref)}
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="watch-add" className="flex flex-col gap-2">
          <h3 id="watch-add" className="text-sm font-semibold">
            {t("home.watch.addLabel")}
          </h3>
          {full ? (
            <p className="text-sm text-muted-foreground">{t("home.watch.full")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
                <SelectTrigger className="w-full" aria-label={t("home.watch.chain")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {CHAIN_CHOICES.map((k) => (
                      <SelectItem key={k} value={k}>
                        <ChainLabel chain={k} short />
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <TokenPicker chain={chain} value={null} onChange={(address) => watchToken({ chain, address })} />
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}

/** Prices of the tokens the owner follows, read from the token catalog the server already keeps. */
export function Watchlist() {
  const t = useT();
  const tokens = useWatchlist();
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
        {tokens.length === 0 ? (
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
                <WatchRow key={`${l.ref.chain}:${l.ref.address}`} lookup={l} />
              ))}
            </ul>
          </Surface>
        )}
      </Widget>
      <WatchlistEditor open={editing} onOpenChange={onOpenChange} lookups={lookups} />
    </>
  );
}
