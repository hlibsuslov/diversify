import { useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import {
  AssetKind,
  COMMODITY_TOKENS,
  ETF_TICKERS,
  type ChainKey,
  type Placement,
  type PlacementOption,
  type PlacementRequest,
  type StableCoin,
} from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { LiquidityChip } from "@/components/common/liquidity-chip";
import { useLiquidity, type LiquidityView } from "@/hooks/use-liquidity";
import { usePlacement, useRepresentations } from "@/hooks/use-tokens";
import { MAINNET_KEYS, chainName } from "@/lib/chains";
import { formatCompactUsd, formatPct, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const ISSUERS: Record<string, string> = { xstocks: "xStocks", ondo: "Ondo", bstocks: "bStocks", tether: "Tether", paxos: "Paxos" };
const issuerName = (id: string | null) => (id ? (ISSUERS[id] ?? id) : null);
const ANYWHERE = "any";

interface AssetRow {
  query: string;
  ticker: string;
  name: string | null;
  issuers: string[];
  chains: ChainKey[];
}

/**
 * Asset first: the owner picks a kind, then an asset; the engine says which issuer's token on which chain to buy, and why
 * (docs/ASSET_PLACEMENT.md). Read-only until baskets span chains.
 */
export function AssetFinderDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<AssetKind>("stock");
  const [search, setSearch] = useState("");
  const [asset, setAsset] = useState<AssetRow | null>(null);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setAsset(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="lg" variant="outline">
          <SearchIcon data-icon="inline-start" />
          {t("baskets.finder.trigger")}
        </Button>
      </DialogTrigger>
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
            <PlacementView asset={asset} onBack={() => setAsset(null)} />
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
      const q = search.trim();
      return q.length >= 2 ? [{ query: q, ticker: q.toUpperCase(), name: null, issuers: [], chains: [] }] : [];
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
  }, [kind, search, groups.data, t]);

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
      {shares && groups.isFetching && rows.length === 0 && <Skeleton className="h-14 w-full" />}
      {rows.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {rows.map((r) => (
            <li key={r.query}>
              <button
                type="button"
                onClick={() => onPick(r)}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left ring-1 ring-foreground/10 transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-primary"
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
        shares && search.trim().length >= 2 && !groups.isFetching && <p className="text-sm text-muted-foreground">{t("baskets.finder.none")}</p>
      )}
    </div>
  );
}

const DEPOSITS: { chain: ChainKey; coin: StableCoin }[] = MAINNET_KEYS.flatMap((chain) => (["USDT", "USDC"] as const).map((coin) => ({ chain, coin })));

function PlacementView({ asset, onBack }: { asset: AssetRow; onBack: () => void }) {
  const t = useT();
  const [buy, setBuy] = useState("10");
  const [deposit, setDeposit] = useState(ANYWHERE);
  const buyUsd = Number(normalizeDecimal(buy));
  const req: PlacementRequest | null =
    Number.isFinite(buyUsd) && buyUsd > 0
      ? {
          query: asset.query,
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
      {placement.data && <PlacementResult placement={placement.data} />}
    </div>
  );
}

function PlacementResult({ placement }: { placement: Placement }) {
  const t = useT();
  // One card per issuer: its best option (the ranking already put it first); the rest under "Other networks".
  const byIssuer = new Map<string, PlacementOption>();
  for (const o of placement.options) if (!byIssuer.has(o.issuer ?? o.address)) byIssuer.set(o.issuer ?? o.address, o);
  const best = [...byIssuer.values()];
  const others = placement.options.filter((o) => !best.includes(o));
  const recommended = placement.options.find((o) => o.recommended);
  // One look at every option, at the buy size asked about: unmeasured ones are queued by looking, no button.
  const liquidity = useLiquidity(placement.options.map((o) => ({ chain: o.chain, address: o.address, buyUsd: placement.buyUsd })));
  const card = (o: PlacementOption) => (
    <OptionCard key={`${o.chain}:${o.address}`} option={o} liquidity={liquidity.profileOf(o.chain, o.address)} loading={liquidity.loading} />
  );
  return (
    <div className="flex flex-col gap-3" data-testid="placement-result">
      <p className="text-sm">
        {recommended
          ? t("baskets.finder.why", {
              what: `${issuerName(recommended.issuer) ?? recommended.symbol} · ${chainName(recommended.chain)}`,
              pct: formatPct(recommended.costPct.total ?? 0),
            })
          : t(placement.options.some((o) => o.eligible === null) ? "baskets.finder.noneYet" : "baskets.finder.noneFits")}
      </p>
      <ul className="flex flex-col gap-2">{best.map(card)}</ul>
      {others.length > 0 && (
        <details className="group text-sm">
          <summary className="cursor-pointer text-muted-foreground select-none">{t("baskets.finder.otherNetworks", { count: others.length })}</summary>
          <ul className="mt-2 flex flex-col gap-2">{others.map(card)}</ul>
        </details>
      )}
      {placement.notes.map((n) => (
        <p key={n} className="text-xs text-muted-foreground">
          {n}
        </p>
      ))}
    </div>
  );
}

function OptionCard({ option: o, liquidity, loading }: { option: PlacementOption; liquidity: LiquidityView | undefined; loading: boolean }) {
  const t = useT();
  const failed = o.checks.find((c) => c.ok === false);
  // A token not measured yet is the chip's to say ("Measuring…"), not a second line.
  const unknown = o.checks.find((c) => c.ok === null && c.code !== "liquidity" && c.code !== "assessed");
  const deciding = o.checks.find((c) => c.code === "liquidity" && c.ok === true);
  return (
    <li className={cn("flex flex-col gap-1.5 rounded-xl p-3 ring-1 ring-foreground/10", o.recommended && "bg-accent/40 ring-2 ring-primary/50")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{issuerName(o.issuer) ?? o.symbol}</span>
        <span className="text-sm text-muted-foreground">{o.symbol}</span>
        <Badge variant="neutral" className="gap-1">
          <ChainIcon chain={o.chain} size={12} />
          {chainName(o.chain)}
        </Badge>
        <span className="ml-auto">
          {o.recommended ? (
            <Badge variant="success">{t("baskets.finder.recommended")}</Badge>
          ) : o.eligible === false ? (
            <Badge variant="neutral">{t("baskets.finder.notEligible")}</Badge>
          ) : null}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground tabular-nums">
        <LiquidityChip profile={liquidity} loading={loading} />
        <span>
          {t("baskets.finder.perBuy")}: {o.costPct.total === null ? "—" : formatPct(o.costPct.total)}
        </span>
        {o.liquidityUsd !== null && (
          <span>
            {t("baskets.finder.pools")}: {formatCompactUsd(o.liquidityUsd)}
          </span>
        )}
        {deciding && !o.liquidityUsd && <span>{deciding.text}</span>}
      </div>
      {!o.recommended && (failed ?? unknown) && <p className="text-xs text-muted-foreground">{(failed ?? unknown)?.text}</p>}
    </li>
  );
}
