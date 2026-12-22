import { useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import {
  AssetKind,
  assetGroupKey,
  assetKindOf,
  COMMODITY_TOKENS,
  ETF_TICKERS,
  type ChainKey,
  type Placement,
  type PlacementOption,
  type PlacementRequest,
  type StableCoin,
  TrustTier,
  trustTier,
} from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { ChainComparison } from "@/components/common/chain-comparison";
import { costWithPct, optionWho } from "@/components/common/chain-comparison-model";
import { usePlacement, useRepresentations, useTokens } from "@/hooks/use-tokens";
import { MAINNET_KEYS, chainName } from "@/lib/chains";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName } from "@/lib/stocks";

const ANYWHERE = "any";

interface AssetRow {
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
          <Button size="lg" variant="outline">
            <SearchIcon data-icon="inline-start" />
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
            className="w-full"
            aria-label={t("baskets.finder.kind")}
            value={kind}
            onValueChange={(v) => {
              setKind(v as AssetKind);
              setAsset(null);
            }}
          >
            {AssetKind.options.map((k) => (
              <SegmentedControlItem key={k} value={k}>
                {t(`baskets.finder.kinds.${k}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          {asset ? (
            <PlacementView asset={asset} onBack={() => setAsset(null)} {...(add && { add })} />
          ) : (
            <AssetList kind={kind} search={search} onSearch={setSearch} onPick={setAsset} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AssetList({ kind, search, onSearch, onPick }: { kind: AssetKind; search: string; onSearch: (s: string) => void; onPick: (a: AssetRow) => void }) {
  const t = useT();
  const shares = kind === "stock" || kind === "etf";
  const groups = useRepresentations(search, { enabled: shares });
  const q = search.trim();
  // Crypto: the catalog's ranked search (the picker's), one row per asset (assetGroupKey), placed from its best token.
  const coins = useTokens({ q, assetClass: "crypto", mainnet: true, limit: 30 }, { enabled: kind === "crypto" && q.length >= 2 });
  const fetching = shares ? groups.isFetching : kind === "crypto" && coins.isFetching;
  const rows = useMemo<AssetRow[]>(() => {
    if (kind === "commodity") {
      const byUnderlying = new Map<string, AssetRow>();
      for (const c of COMMODITY_TOKENS) {
        const row = byUnderlying.get(c.underlying) ?? { query: c.underlying, ticker: c.underlying, name: t("baskets.finder.gold"), issuers: [], chains: [] };
        row.issuers = [...new Set([...row.issuers, c.issuer])];
        row.chains = [...new Set([...row.chains, c.chain])];
        byUnderlying.set(c.underlying, row);
      }
      return [...byUnderlying.values()];
    }
    if (kind === "crypto") {
      if (q.length < 2) return [];
      const byAsset = new Map<string, AssetRow>();
      for (const token of coins.data?.items ?? []) {
        // Only what placement rule 1 counts as verified: issuer list, pinned or CoinGecko-matched; a curated list alone is not.
        if (assetKindOf(token) !== "crypto" || trustTier(token) !== TrustTier.vouched) continue;
        const key = assetGroupKey(token);
        const row = byAsset.get(key) ?? {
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
    }
    return (groups.data ?? [])
      .filter((g) => ETF_TICKERS.has(g.underlying) === (kind === "etf"))
      .map((g) => ({
        query: g.underlying,
        ticker: g.underlying,
        name: g.name,
        issuers: [...new Set(g.representations.map((r) => r.provider))],
        chains: [...new Set(g.representations.map((r) => r.chain as ChainKey))],
      }));
  }, [kind, q, coins.data, groups.data, t]);

  return (
    <div className="flex flex-col gap-3">
      {kind !== "commodity" && (
        <Input
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={t(kind === "crypto" ? "baskets.finder.searchCrypto" : "baskets.finder.search")}
          aria-label={t("baskets.finder.searchLabel")}
          autoFocus
        />
      )}
      {fetching && rows.length === 0 && <Skeleton className="h-14 w-full" />}
      {rows.length > 0 ? (
        <ul className="flex flex-col">
          {rows.map((r) => (
            <li key={r.query} className="border-t border-border/70 first:border-t-0">
              <button
                type="button"
                onClick={() => onPick(r)}
                className="flex w-full items-center gap-3 px-1 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-primary"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {r.ticker}
                    {r.name && <span className="font-normal text-muted-foreground"> · {r.name}</span>}
                  </span>
                  {r.issuers.length > 0 && <span className="block truncate text-xs text-muted-foreground">{r.issuers.map(issuerName).join(", ")}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                  {r.chains.map((c) => (
                    <ChainIcon key={c} chain={c} size={14} />
                  ))}
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        kind !== "commodity" && q.length >= 2 && !fetching && <p className="text-sm text-muted-foreground">{t("baskets.finder.none")}</p>
      )}
    </div>
  );
}

const DEPOSITS: { chain: ChainKey; coin: StableCoin }[] = MAINNET_KEYS.flatMap((chain) => (["USDT", "USDC"] as const).map((coin) => ({ chain, coin })));

function PlacementView({ asset, onBack, add }: { asset: AssetRow; onBack: () => void; add?: FinderAdd }) {
  const t = useT();
  const [buy, setBuy] = useState("10");
  const [deposit, setDeposit] = useState(ANYWHERE);
  const buyUsd = Number(normalizeDecimal(buy));
  const req: PlacementRequest | null =
    Number.isFinite(buyUsd) && buyUsd > 0
      ? {
          ...(asset.token ? { chain: asset.token.chain, token: asset.token.address } : { query: asset.query }),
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
          <Input id="finder-buy" inputMode="decimal" value={buy} onChange={(e) => setBuy(e.target.value)} className="tabular-nums" />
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
      {placement.isError && (
        <Alert variant="danger">
          <AlertDescription>{placement.error instanceof Error ? placement.error.message : t("baskets.finder.failed")}</AlertDescription>
        </Alert>
      )}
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
          : t(placement.options.some((o) => o.eligible === null) ? "baskets.finder.noneYet" : "baskets.finder.noneFits")}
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
