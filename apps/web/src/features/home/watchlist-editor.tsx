import { useRef, useState } from "react";
import { CheckIcon, PlusIcon, XIcon } from "lucide-react";
import { marketFigures, MAX_WATCHED, type ChainKey, type Token } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { LivelyMascot } from "@/components/common/lively-mascot";
import { play } from "@/components/common/mascot-stage";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { TokenIcon } from "@/components/common/token-icon";
import { MarketValue } from "@/components/common/market-value";
import { chainShortName } from "@/features/wallets/chain-names";
import { useDebounced } from "@/hooks/use-debounced";
import { useInfiniteTokens } from "@/hooks/use-tokens";
import { useEditWatchlist, watchTokenKey } from "@/hooks/use-watchlist";
import { MAINNET_KEYS } from "@/lib/chains";
import { formatPriceUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import type { TokenLookup } from "./use-token-lookups";

const PAGE_SIZE = 24;
const mainnets = new Set<ChainKey>(MAINNET_KEYS.filter((chain) => chain !== "mock"));
const tickerOf = (token: Token) => token.stock?.ticker.toUpperCase() ?? token.symbol;

/** Put catalog identity after the ticker, only showing a network or address when it distinguishes listings. */
function listingDetail(token: Token, alternatives: readonly Token[]): string {
  const issuer = token.stock ? PROVIDER_NAME[token.stock.provider] : null;
  const network = alternatives.length > 1 ? chainShortName(token.chain) : null;
  const shortAddress =
    alternatives.filter((other) => other.chain === token.chain && other.stock?.provider === token.stock?.provider).length > 1
      ? shortMiddle(token.address, 5, 4)
      : null;
  return [issuer, network, shortAddress].filter(Boolean).join(" · ");
}

export function WatchlistEditor({ onOpenChange, lookups }: { onOpenChange: (open: boolean) => void; lookups: TokenLookup[] }) {
  const t = useT();
  const edit = useEditWatchlist();
  const input = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const query = search.trim();
  const debounced = useDebounced(query, 180);
  const results = useInfiniteTokens({
    // Ranked like the token picker: a search by match, trust and market-cap rank; testnets kept out on the server.
    ...(debounced ? { q: debounced, sort: "rank" } : { trusted: true, sort: "rank" }),
    mainnet: true,
    limit: PAGE_SIZE,
  });
  const loading = query !== debounced || results.isPending || results.isPlaceholderData;
  const matches = new Map(
    (loading ? [] : (results.data?.pages.flatMap((page) => page.items) ?? []))
      .filter((token) => mainnets.has(token.chain))
      .map((token) => [watchTokenKey(token), token]),
  );
  const catalog = new Map(matches);
  for (const { ref, token } of lookups) if (token) catalog.set(watchTokenKey(ref), token);
  const byTicker = new Map<string, Token[]>();
  for (const token of catalog.values()) {
    const ticker = tickerOf(token).toUpperCase();
    const alternatives = byTicker.get(ticker);
    if (alternatives) alternatives.push(token);
    else byTicker.set(ticker, [token]);
  }
  const detailOf = (token: Token) => listingDetail(token, byTicker.get(tickerOf(token).toUpperCase()) ?? []);
  const following = new Set(lookups.map(({ ref }) => watchTokenKey(ref)));
  const full = following.size >= MAX_WATCHED;
  const canLoadMore = query !== "" && results.hasNextPage;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[min(32rem,86dvh)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (window.matchMedia("(pointer: fine)").matches) input.current?.focus();
          else if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
      >
        <div className="flex shrink-0 items-center gap-2 px-4 pt-4 pr-12 pb-3 sm:px-5 sm:pr-14">
          <Searcher busy={loading} />
          <DialogTitle className="text-lg font-semibold">{t("home.watch.editTitle")}</DialogTitle>
          <DialogDescription className="sr-only">{t("home.watch.editDesc", { max: MAX_WATCHED })}</DialogDescription>
        </div>
        <Command label={t("home.watch.search")} shouldFilter={false} loop className="h-auto min-h-0 flex-1 rounded-none! bg-transparent p-0">
          <div className="shrink-0 px-3 pb-2 sm:px-4 [&_[data-slot=input-group]]:h-10!">
            <CommandInput ref={input} value={search} onValueChange={setSearch} placeholder={t("home.watch.search")} />
          </div>
          {lookups.length > 0 && (
            <div className="shrink-0 border-b border-border/70 px-4 pt-0.5 pb-2 sm:px-5">
              <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t("home.watch.following")}</p>
              <ul aria-label={t("home.watch.following")} className="flex max-h-21 flex-wrap gap-1.5 overflow-y-auto">
                {lookups.map(({ ref, token }) => {
                  const symbol = token ? tickerOf(token) : shortMiddle(ref.address, 6, 4);
                  const detail = token ? detailOf(token) : chainShortName(ref.chain);
                  const label = detail ? `${symbol} · ${detail}` : symbol;
                  return (
                    <li key={watchTokenKey(ref)} className="min-w-0 max-w-full">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="max-w-full gap-1.5 bg-muted/60 px-2"
                        aria-label={t("home.watch.remove", { symbol: label })}
                        onClick={(event) => {
                          edit(ref, false);
                          setAnnouncement(t("home.watch.removed", { symbol: label }));
                          if (event.detail === 0) input.current?.focus({ preventScroll: true });
                        }}
                      >
                        <TokenIcon chain={ref.chain} asset={ref.address} symbol={token?.symbol} size="xs" />
                        <span className="min-w-0 truncate">{symbol}</span>
                        {detail && <span className="min-w-0 truncate text-xs text-muted-foreground">{detail}</span>}
                        <XIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <CommandList className="min-h-0 max-h-none flex-1 px-2 sm:px-3">
            {loading ? (
              <p role="status" className="px-3 py-5 text-sm text-muted-foreground">
                {t("common.loading")}
              </p>
            ) : results.isError && matches.size === 0 ? (
              <div className="flex flex-wrap items-center gap-2 px-3 py-4">
                <p role="status" className="text-sm text-muted-foreground">
                  {t("home.watch.searchFailed")}
                </p>
                <Button variant="ghost" size="sm" onClick={() => void results.refetch()}>
                  {t("common.tryAgain")}
                </Button>
              </div>
            ) : matches.size === 0 ? (
              <p role="status" className="px-3 py-5 text-sm text-muted-foreground">
                {t("home.watch.noMatches")}
              </p>
            ) : (
              <CommandGroup heading={query ? t("home.watch.results") : t("home.watch.popular")}>
                {Array.from(matches, ([key, token]) => {
                  const ticker = tickerOf(token);
                  const detail = detailOf(token);
                  const followed = following.has(key);
                  return (
                    <CommandItem
                      key={key}
                      value={key}
                      aria-label={[ticker, token.name, detail].filter(Boolean).join(" · ")}
                      disabled={followed || full}
                      className="min-h-12 cursor-pointer gap-2.5 py-2"
                      onSelect={() => {
                        edit({ chain: token.chain, address: token.address }, true);
                        play("nod");
                        setAnnouncement(t("home.watch.added", { symbol: detail ? `${ticker} · ${detail}` : ticker }));
                      }}
                    >
                      <TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="md" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-semibold">{ticker}</span>
                        <span className="truncate text-xs text-muted-foreground">{[token.name, detail].filter(Boolean).join(" · ")}</span>
                      </span>
                      <MarketValue
                        figure={marketFigures(token).price}
                        chain={token.chain}
                        format={formatPriceUsd}
                        className="shrink-0 text-xs font-medium text-muted-foreground tabular-nums"
                      />
                      <CommandShortcut className="ml-0">
                        {followed ? (
                          <>
                            <CheckIcon aria-hidden="true" className="size-4 text-success" />
                            <span className="sr-only">{t("home.watch.following")}</span>
                          </>
                        ) : (
                          <PlusIcon aria-hidden="true" className="size-4" />
                        )}
                      </CommandShortcut>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
          {!loading && canLoadMore && (
            <Button
              variant="ghost"
              size="sm"
              className="my-1 shrink-0 self-center"
              loading={results.isFetchingNextPage}
              onClick={() => void results.fetchNextPage()}
            >
              {t("home.watch.more")}
            </Button>
          )}
        </Command>
        <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3 sm:px-5">
          <span className="text-xs text-muted-foreground tabular-nums">
            {full ? t("home.watch.full") : t("home.watch.count", { count: following.size, max: MAX_WATCHED })}
          </span>
          <span role="status" className="sr-only">
            {announcement}
          </span>
          <Button onClick={() => onOpenChange(false)}>{t("home.watch.done")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** It looks for as long as the search goes on, and nods at what is added. */
const Searcher = ({ busy }: { busy: boolean }) => <LivelyMascot leads="window" mood="look" live={busy || "once"} className="-my-2.5 -ml-2 size-12" />;
