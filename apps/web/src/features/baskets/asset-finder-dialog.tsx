import { type ReactNode, useDeferredValue, useId, useMemo, useState } from "react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import {
  type AssetCatalogRow,
  AssetKind,
  type AssetTheme,
  assetGroupKey,
  assetKindOf,
  ETF_TICKERS,
  type ChainKey,
  type Placement,
  type PlacementOption,
  type PlacementRequest,
  type PlacementWhy,
  type StableCoin,
  TrustTier,
  trustTier,
} from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChainIcon } from "@/components/common/chain-icon";
import { ChainComparison } from "@/components/common/chain-comparison";
import { OldSources } from "@/components/common/catalog-sources";
import { DEFAULT_BUY_USD, useBuySize } from "@/hooks/buy-context";
import { ErrorState, LoadingRows, RetryLine } from "@/components/common/states";
import { costWithPct, noneText, optionWho, PREMIUM_SHOWN_PCT } from "@/components/common/chain-comparison-model";
import { sizeText, waitText } from "@/components/common/liquidity-chip-model";
import { useAssetCatalog, usePlacement, useRepresentations, useTokens } from "@/hooks/use-tokens";
import { MAINNET_KEYS, chainName } from "@/lib/chains";
import { formatFeeUsd, formatPct, normalizeDecimal } from "@/lib/format";
import { type Locale, type Translate, useLocale, useT } from "@/lib/i18n";
import { cn } from "cn";
import { issuerName } from "@/lib/stocks";
import { catalogCost, catalogStatus, followsName, matchesSearch, minBuyShown, rowOption } from "./asset-catalog-model";

const ANYWHERE = "any";
const PAGE = 20;

export interface AssetRow {
  /** Stable key of the line. */
  id: string;
  kind: AssetKind;
  query: string;
  /** A crypto suggestion: its best token, which the placement starts from (with the asset's other deployments). */
  token?: { chain: ChainKey; address: string };
  ticker: string;
  name: string | null;
  issuers: string[];
  chains: ChainKey[];
}

/** What the finder does with an option when it is opened from a basket: put it in. */
export interface FinderAdd {
  onAdd: (option: PlacementOption) => void;
  /** The basket already lists this token on this chain. */
  has: (option: PlacementOption) => boolean;
  /** The basket can take no more tokens. */
  full: boolean;
}

/**
 * Asset first: the owner picks a kind, then an asset; the engine says which issuer's token on which chain to buy, and why
 * (docs/ASSET_PLACEMENT.md). On its own it only reads. Opened from a basket (`add`, and `open` controlled by the basket's editor),
 * every option can be added to it: a token on another chain than the basket's own becomes a row with that chain.
 */
export function AssetFinderDialog({ add, open: openProp, onOpenChange }: { add?: FinderAdd; open?: boolean; onOpenChange?: (open: boolean) => void } = {}) {
  const t = useT();
  const [own, setOwn] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : own;
  const [kind, setKind] = useState<AssetKind>("stock");
  const [search, setSearch] = useState("");
  const [asset, setAsset] = useState<AssetRow | null>(null);
  // One buy, for the list and the asset alike; untouched, it follows the strategies' slice.
  const [buyText, setBuyText] = useState<string | null>(null);
  const buySize = useBuySize().buyUsd;
  const buy = buyText ?? String(buySize);
  // Closed by the basket after an add, or by the dialog itself: either way the next opening starts at the list.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) setAsset(null);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!controlled) setOwn(o);
        onOpenChange?.(o);
      }}
    >
      {!controlled && (
        <DialogTrigger asChild>
          <Button size="xl" variant="ghost" className="rounded-xl px-2.5 text-muted-foreground max-[374px]:order-last max-[374px]:-ml-2.5">
            <SearchIcon data-icon="inline-start" className="size-[18px]" strokeWidth={1.8} />
            {t("baskets.finder.trigger")}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("baskets.finder.title")}</DialogTitle>
          <DialogDescription>{t("baskets.finder.desc")}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-4">
          <SegmentedControl
            width="full"
            aria-label={t("baskets.finder.kind")}
            value={kind}
            onValueChange={(v) => {
              setKind(v as AssetKind);
              setAsset(null);
              // Choosing a kind means browsing it; typing is what searches across them.
              setSearch("");
            }}
          >
            {AssetKind.options.map((k) => (
              <SegmentedControlItem key={k} value={k}>
                {t(`baskets.finder.kinds.${k}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {asset ? (
            <PlacementView asset={asset} buy={buy} onBuy={setBuyText} onBack={() => setAsset(null)} {...(add && { add })} />
          ) : (
            <AssetList kind={kind} search={search} onSearch={setSearch} buy={buy} onBuy={setBuyText} onPick={setAsset} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ListProps {
  kind: AssetKind;
  search: string;
  onSearch: (s: string) => void;
  buy: string;
  onBuy: (s: string) => void;
  onPick: (a: AssetRow) => void;
}

/** Browsing is the catalog of one kind; typing searches every kind. */
function AssetList({ kind, search, onSearch, buy, onBuy, onPick }: ListProps) {
  const t = useT();
  const typed = Number(normalizeDecimal(buy));
  const buyUsd = useDeferredValue(Number.isFinite(typed) && typed > 0 ? typed : DEFAULT_BUY_USD);
  const q = useDeferredValue(search.trim());

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-3">
        <Field className="min-w-0 flex-1">
          <FieldLabel htmlFor="finder-search">{t("baskets.finder.searchLabel")}</FieldLabel>
          <Input id="finder-search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={t("baskets.finder.search")} />
        </Field>
        <Field className="w-28 shrink-0">
          <FieldLabel htmlFor="finder-list-buy">{t("baskets.finder.browseBuy")}</FieldLabel>
          <Input id="finder-list-buy" inputMode="decimal" value={buy} onChange={(e) => onBuy(e.target.value)} className="tabular-nums" />
        </Field>
      </div>
      <OldSources {...(q.length < 2 && { kind })} />
      {q.length >= 2 ? (
        <SearchResults q={q} buyUsd={buyUsd} onPick={onPick} />
      ) : kind === "crypto" ? (
        <CryptoList onPick={onPick} />
      ) : (
        <CatalogList key={kind} kind={kind} buyUsd={buyUsd} onPick={onPick} />
      )}
    </div>
  );
}

const ALL = "all";

/** One kind, filled without typing: theme chips, then what can be bought, priced for one buy. */
function CatalogList({ kind, buyUsd, onPick }: { kind: AssetKind; buyUsd: number; onPick: (a: AssetRow) => void }) {
  const t = useT();
  const [theme, setTheme] = useState<AssetTheme | typeof ALL>(ALL);
  const [limit, setLimit] = useState(PAGE);
  const catalog = useAssetCatalog({ kind, ...(theme !== ALL && { theme }), buyUsd, limit });
  // The chips of the kind stay while another theme loads.
  const [themes, setThemes] = useState<AssetTheme[]>([]);
  const served = catalog.data?.themes.map((x) => x.theme);
  if (served && served.join() !== themes.join()) setThemes(served);
  const rows = catalog.data?.rows ?? [];
  const line = (r: AssetCatalogRow) => <CatalogLine key={r.id} row={r} buyUsd={catalog.data?.buyUsd ?? buyUsd} onPick={onPick} />;
  const tokens = rows.filter((r) => r.instrument === "token");
  const funds = rows.filter((r) => r.instrument !== "token");

  return (
    <div className="flex flex-col gap-2">
      {themes.length > 1 && (
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={theme}
          onValueChange={(v) => {
            if (!v) return;
            setTheme(v as AssetTheme | typeof ALL);
            setLimit(PAGE);
          }}
          className="w-full overflow-x-auto p-0.5"
          aria-label={t("baskets.finder.themeLabel")}
        >
          {[ALL, ...themes].map((x) => (
            <ToggleGroupItem key={x} value={x}>
              {t(`baskets.finder.themes.${x as AssetTheme | typeof ALL}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {theme === "leveraged" && <p className="text-sm text-muted-foreground">{t("baskets.finder.leveragedNote")}</p>}
      {catalog.isError && catalog.data && <RetryLine text={t("baskets.finder.old")} onRetry={() => void catalog.refetch()} />}
      {catalog.isError && !catalog.data ? (
        <ErrorState error={catalog.error} onRetry={() => void catalog.refetch()} />
      ) : catalog.isPending ? (
        <LoadingRows rows={3} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("baskets.finder.empty")}</p>
      ) : kind === "commodity" ? (
        <>
          {tokens.length > 0 && (
            <Group title={t("baskets.finder.tokens")} hint={t("baskets.finder.tokensHint")}>
              {tokens.map(line)}
            </Group>
          )}
          {funds.length > 0 && (
            <Group title={t("baskets.finder.funds")} hint={t("baskets.finder.fundsHint")}>
              {funds.map(line)}
            </Group>
          )}
        </>
      ) : (
        <ul className="flex flex-col">{rows.map(line)}</ul>
      )}
      {catalog.data && rows.length < catalog.data.total && limit < 50 && (
        <Button type="button" variant="ghost" size="sm" className="self-center" onClick={() => setLimit(50)}>
          {t("baskets.finder.showMore")}
        </Button>
      )}
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h3 id={id} className="flex flex-wrap items-baseline gap-x-2 pt-2 text-sm font-medium">
        {title}
        <span className="text-xs font-normal text-muted-foreground">{hint}</span>
      </h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

const LINE =
  "flex w-full items-center gap-3 px-1 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary";

const assetRowOf = (r: AssetCatalogRow, locale: Locale): AssetRow => ({
  id: r.id,
  kind: r.kind,
  ...("query" in r.open ? { query: r.open.query } : { query: r.ticker, token: { chain: r.open.chain, address: r.open.token } }),
  ticker: r.ticker,
  name: followsName(r, locale),
  issuers: [],
  chains: [],
});

/** What it is, the engine's way to buy it, one buy's cost, and in one line whether this buy can happen. */
function CatalogLine({ row, buyUsd, onPick, kindLabel }: { row: AssetCatalogRow; buyUsd: number; onPick: (a: AssetRow) => void; kindLabel?: string }) {
  const t = useT();
  const { locale } = useLocale();
  const option = rowOption(row);
  const cost = catalogCost(row);
  const status = catalogStatus(row);
  const min = minBuyShown(row, buyUsd);
  const usd = sizeText(buyUsd);
  // A token is its own name; a fund or a share is what it follows.
  const named = row.instrument === "token" || row.kind === "stock";
  const title = named ? row.ticker : followsName(row, locale);
  const who = [named ? null : row.ticker, option && (issuerName(option.issuer) ?? option.symbol), option && chainName(option.chain)];
  const words =
    min !== null
      ? t("baskets.finder.minBuy", { usd: sizeText(min) })
      : status.kind === "fine"
        ? t("baskets.finder.enough", { usd })
        : status.kind === "closed"
          ? t(cost ? "compare.measuredClosed" : "baskets.finder.marketClosed")
          : status.kind === "queued" && status.position !== null
            ? t("baskets.finder.measuring", { position: status.position })
            : status.kind === "blocked"
              ? whyText(status.why, t)
              : [t("baskets.finder.notMeasured"), status.kind === "unmeasured" && status.wait && waitText(status.wait, t)].filter(Boolean).join(" · ");
  const Mark = min !== null || status.kind === "blocked" ? TriangleAlertIcon : status.kind === "fine" ? CheckIcon : ClockIcon;
  const notes = [
    row.leverage < 0 ? t("baskets.finder.inverse") : null,
    row.holds === "futures" || row.holds === "miners" ? t(`baskets.finder.holds.${row.holds}`) : null,
    row.unit.of === "share" && (row.unit.perToken ?? 1) >= 2 ? t("baskets.finder.perToken", { count: row.unit.perToken ?? 1 }) : null,
    row.premiumPct !== null && Math.abs(row.premiumPct) >= PREMIUM_SHOWN_PCT
      ? t("compare.premium", { pct: formatPct(row.premiumPct, { sign: true, digits: 1 }) })
      : null,
  ].filter(Boolean);

  return (
    <li className="border-t border-border/70 first:border-t-0">
      <button type="button" onClick={() => onPick(assetRowOf(row, locale))} className={LINE}>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
            {title}
            {row.leverage !== 1 && <Badge variant="outline">{row.leverage}x</Badge>}
            {kindLabel && <span className="text-xs font-normal text-muted-foreground">{kindLabel}</span>}
          </span>
          <span className="block text-xs text-muted-foreground">{who.filter(Boolean).join(" · ")}</span>
          <span className="mt-0.5 flex items-start gap-1 text-xs text-muted-foreground">
            <Mark
              className={cn("mt-px size-3.5 shrink-0", Mark === CheckIcon && "text-success", Mark === TriangleAlertIcon && "text-warning")}
              aria-hidden="true"
            />
            <span>{[words, ...notes].join(" · ")}</span>
          </span>
        </span>
        <span className="shrink-0 text-right tabular-nums">
          {cost ? (
            <>
              <span className="block text-sm font-medium">{formatFeeUsd(cost.usd)}</span>
              <span className="block text-xs text-muted-foreground">{formatPct(cost.pct)}</span>
            </>
          ) : (
            <span className="block text-xs text-muted-foreground">{t("baskets.finder.costUnknown")}</span>
          )}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

/** The reason there is nothing to buy, in the comparison's words. */
function whyText(why: PlacementWhy, t: Translate): string {
  const { code, usd, pct } = why;
  if (code === "not_measured" || code === "outdated") return t("baskets.finder.notMeasured");
  if (code === "market_closed") return t("baskets.finder.marketClosed");
  if (code === "no_sale_back" || ((code === "too_large" || code === "small_pools") && usd === null)) return t("compare.why.no_market");
  return t(`compare.why.${code}`, { usd: usd === null ? "—" : sizeText(usd), pct: formatPct(pct) });
}

/** A line the catalog has no price for: a search hit, or a coin. */
function PlainLine({ row, onPick, kindLabel }: { row: AssetRow; onPick: (a: AssetRow) => void; kindLabel?: string }) {
  return (
    <li className="border-t border-border/70 first:border-t-0">
      <button type="button" onClick={() => onPick(row)} className={LINE}>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {row.ticker}
            {row.name && <span className="font-normal text-muted-foreground"> · {row.name}</span>}
          </span>
          {(kindLabel || row.issuers.length > 0) && (
            <span className="block truncate text-xs text-muted-foreground">
              {[kindLabel, row.issuers.map(issuerName).join(", ")].filter(Boolean).join(" · ")}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
          {row.chains.map((c) => (
            <ChainIcon key={c} chain={c} size={14} />
          ))}
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

/** Crypto: the catalog's ranked search (the picker's), one row per asset (assetGroupKey), placed from its best token. */
function useCoins(q: string) {
  const coins = useTokens({ ...(q && { q }), assetClass: "crypto", mainnet: true, limit: 30 });
  const rows = useMemo(() => {
    const byAsset = new Map<string, AssetRow>();
    for (const token of coins.data?.items ?? []) {
      // Only what placement rule 1 counts as verified: issuer list, pinned or CoinGecko-matched; a curated list alone is not.
      if (assetKindOf(token) !== "crypto" || trustTier(token) !== TrustTier.vouched) continue;
      const key = assetGroupKey(token);
      const row = byAsset.get(key) ?? {
        id: `crypto:${key}`,
        kind: "crypto" as const,
        query: key,
        token: { chain: token.chain, address: token.address },
        ticker: token.symbol.toUpperCase(),
        name: token.name,
        issuers: [],
        chains: [],
      };
      row.chains = [...new Set([...row.chains, token.chain])];
      byAsset.set(key, row);
    }
    return [...byAsset.values()].slice(0, 8);
  }, [coins.data]);
  return { rows, fetching: coins.isFetching, error: coins.error, retry: () => void coins.refetch() };
}

function CryptoList({ onPick }: { onPick: (a: AssetRow) => void }) {
  const t = useT();
  const { rows, fetching, error, retry } = useCoins("");
  if (fetching && rows.length === 0) return <LoadingRows rows={3} />;
  if (error && rows.length === 0) return <ErrorState error={error} onRetry={retry} />;
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("baskets.finder.noCoins")}</p>;
  return (
    <>
      {error && <RetryLine text={t("baskets.finder.old")} onRetry={retry} />}
      <ul className="flex flex-col">
        {rows.map((r) => (
          <PlainLine key={r.id} row={r} onPick={onPick} />
        ))}
      </ul>
    </>
  );
}

/** Every kind at once: the catalog's funds and commodities with their prices, then shares and coins the lists have. */
function SearchResults({ q, buyUsd, onPick }: { q: string; buyUsd: number; onPick: (a: AssetRow) => void }) {
  const t = useT();
  const { locale } = useLocale();
  const commodities = useAssetCatalog({ kind: "commodity", buyUsd, limit: 50 });
  const funds = useAssetCatalog({ kind: "etf", buyUsd, limit: 50 });
  const leveraged = useAssetCatalog({ kind: "etf", theme: "leveraged", buyUsd, limit: 50 });
  const groups = useRepresentations(q);
  const coins = useCoins(q);
  const priced = [commodities, funds, leveraged].flatMap((c) => c.data?.rows ?? []).filter((r) => matchesSearch(r, q, locale));
  const known = new Set(priced.map((r) => r.ticker.toUpperCase()));
  const shares: AssetRow[] = (groups.data ?? [])
    .filter((g) => !known.has(g.underlying.toUpperCase()))
    .map((g) => ({
      id: `share:${g.underlying}`,
      kind: ETF_TICKERS.has(g.underlying) ? "etf" : "stock",
      query: g.underlying,
      ticker: g.underlying,
      name: g.name,
      issuers: [...new Set(g.representations.map((r) => r.provider))],
      chains: [...new Set(g.representations.map((r) => r.chain as ChainKey))],
    }));
  const fetching = [commodities, funds, leveraged, groups].some((c) => c.isFetching) || coins.fetching;
  const failed = [commodities, funds, leveraged, groups].filter((c) => c.isError);
  const error = failed[0]?.error ?? coins.error;
  const retry = () => {
    for (const c of failed) void c.refetch();
    if (coins.error) coins.retry();
  };
  const nothing = priced.length + shares.length + coins.rows.length === 0;
  if (nothing && error && !fetching) return <ErrorState error={error} onRetry={retry} />;
  if (nothing) return fetching ? <LoadingRows rows={3} /> : <p className="text-sm text-muted-foreground">{t("baskets.finder.none")}</p>;
  return (
    <>
      {error && <RetryLine text={t("baskets.finder.partial")} onRetry={retry} />}
      <ul className="flex flex-col">
        {priced.map((r) => (
          <CatalogLine key={r.id} row={r} buyUsd={buyUsd} onPick={onPick} kindLabel={t(`baskets.finder.kindOne.${r.kind}`)} />
        ))}
        {[...shares, ...coins.rows].map((r) => (
          <PlainLine key={r.id} row={r} onPick={onPick} kindLabel={t(`baskets.finder.kindOne.${r.kind}`)} />
        ))}
      </ul>
    </>
  );
}

const DEPOSITS: { chain: ChainKey; coin: StableCoin }[] = MAINNET_KEYS.flatMap((chain) => (["USDT", "USDC"] as const).map((coin) => ({ chain, coin })));

function PlacementView({ asset, buy, onBuy, onBack, add }: { asset: AssetRow; buy: string; onBuy: (s: string) => void; onBack: () => void; add?: FinderAdd }) {
  const t = useT();
  const [deposit, setDeposit] = useState(ANYWHERE);
  const buyUsd = Number(normalizeDecimal(buy));
  const req: PlacementRequest | null =
    Number.isFinite(buyUsd) && buyUsd > 0
      ? {
          ...(asset.token ? { chain: asset.token.chain, token: asset.token.address } : { query: asset.query, kind: asset.kind }),
          buyUsd,
          ...(deposit !== ANYWHERE && { deposit: DEPOSITS.find((d) => `${d.chain}:${d.coin}` === deposit) }),
        }
      : null;
  const placement = usePlacement(req);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeftIcon data-icon="inline-start" />
          {t("baskets.finder.back")}
        </Button>
        <span className="truncate text-sm font-medium">
          {asset.ticker}
          {asset.name && <span className="font-normal text-muted-foreground"> · {asset.name}</span>}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="finder-buy">{t("baskets.finder.buy")}</FieldLabel>
          <Input id="finder-buy" inputMode="decimal" value={buy} onChange={(e) => onBuy(e.target.value)} className="tabular-nums" />
        </Field>
        <Field>
          <FieldLabel htmlFor="finder-deposit">{t("baskets.finder.deposit")}</FieldLabel>
          <Select value={deposit} onValueChange={setDeposit}>
            <SelectTrigger id="finder-deposit" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={ANYWHERE}>{t("baskets.finder.anywhere")}</SelectItem>
                {DEPOSITS.map((d) => (
                  <SelectItem key={`${d.chain}:${d.coin}`} value={`${d.chain}:${d.coin}`}>
                    <span className="flex items-center gap-2">
                      <ChainIcon chain={d.chain} size={14} />
                      {d.coin} · {chainName(d.chain)}
                    </span>
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      </div>
      {placement.isPending && req && <Skeleton className="h-28 w-full" />}
      {placement.isError &&
        (placement.data ? (
          <RetryLine text={t("baskets.finder.old")} onRetry={() => void placement.refetch()} />
        ) : (
          <ErrorState title={t("baskets.finder.failed")} error={placement.error} onRetry={() => void placement.refetch()} />
        ))}
      {placement.data && <PlacementResult placement={placement.data} moving={deposit !== ANYWHERE} {...(add && { add })} />}
    </div>
  );
}

function PlacementResult({ placement, moving, add }: { placement: Placement; moving: boolean; add?: FinderAdd }) {
  const t = useT();
  const recommended = placement.options.find((o) => o.recommended);
  return (
    <div className="flex flex-col gap-3" data-testid="placement-result">
      <p className="text-sm">
        {recommended
          ? t("baskets.finder.why", {
              what: `${optionWho(recommended)} · ${chainName(recommended.chain)}`,
              cost: costWithPct(recommended.costPct.total ?? 0, placement.buyUsd),
            })
          : noneText(placement, t)}
      </p>
      <ChainComparison placement={placement} moving={moving} {...(add && { action: (o: PlacementOption) => <AddOption option={o} add={add} /> })} />
    </div>
  );
}

/**
 * Puts an option in the basket. The rules decide what may be bought, so an option that fails one can't be added; one that can't be
 * told yet can (it is measured, never recommended on a guess). Only the recommended one is the primary action.
 */
function AddOption({ option: o, add }: { option: PlacementOption; add: FinderAdd }) {
  const t = useT();
  const added = add.has(o);
  const name = `${optionWho(o)} · ${chainName(o.chain)}`;
  return (
    <Button
      type="button"
      size="sm"
      variant={o.recommended ? "default" : "outline"}
      disabled={added || add.full || o.eligible === false}
      aria-label={t("baskets.finder.addLabel", { name })}
      onClick={() => add.onAdd(o)}
    >
      {added ? t("baskets.finder.inBasket") : t("common.add")}
    </Button>
  );
}
