import { useNavigate } from "react-router";
import { BadgeCheckIcon, ExternalLinkIcon, InfoIcon, RefreshCwIcon, StarIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { LIQUIDITY_LADDER_USD, marketFigures, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Modal } from "@/components/common/modal";
import { StockBadges } from "@/components/common/stock-badges";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PROVIDER_NAME, PROVIDER_URL, stockPremiumPct } from "@/lib/stocks";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Address } from "@/components/common/address";
import { ChainBadge } from "@/components/common/chain-badge";
import { ErrorState, RetryLine } from "@/components/common/states";
import { ContractCheck, ServiceIcon } from "@/components/common/contract-check";
import { LiquidityTable } from "@/components/common/liquidity-chip";
import { MarketValue, useFigureNote } from "@/components/common/market-value";
import { SourcesGear } from "@/components/common/sources-gear";
import { contractNotes, useNoteLabel } from "@/components/common/status-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { useAvailabilityCheck } from "@/hooks/use-availability-check";
import { useLiquidityLookup } from "@/hooks/use-liquidity";
import { useRefreshToken, useToggleFavorite, useToken } from "@/hooks/use-tokens";
import { dexscreenerUrl } from "@/lib/chains";
import { formatAge, formatCompactUsd, formatDate, formatPct, formatPriceUsd, formatUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { checkAndTell, checkDetail, pendingLabel, TradingStatusBadge } from "./availability";

function Metric({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card p-3.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg break-words leading-tight font-semibold tabular-nums">{value}</dd>
      {hint && <p className="text-xs text-pretty break-words text-muted-foreground">{hint}</p>}
    </div>
  );
}

const toneOf = (value: number) => (value > 0 ? "text-success" : value < 0 ? "text-danger" : "text-muted-foreground");

/** What the automated check found, in neutral words. It never stops a purchase: the owner decides. */
function NotesSection({ token }: { token: Token }) {
  const t = useT();
  const label = useNoteLabel();
  const risk = token.risk;
  const notes = contractNotes(risk);
  const plain = !risk ? t("tokens.dialog.unchecked") : notes.length === 0 ? t("tokens.dialog.clean") : null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="notes-heading">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="notes-heading" className="text-sm font-semibold">
          {t("tokens.dialog.notes")}
        </h3>
        {risk && <span className="text-xs text-muted-foreground">{t("tokens.dialog.checked", { when: timeAgo(risk.checkedAt) })}</span>}
      </div>
      <ul className="divide-y overflow-hidden rounded-lg border bg-muted/30">
        {plain ? (
          <li className="flex items-start gap-2.5 px-3 py-2.5 text-sm text-muted-foreground">
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {plain}
          </li>
        ) : (
          notes.map((f) => {
            const title = label(f);
            return (
              <li key={f.code} className="flex items-start gap-2.5 px-3 py-2.5 text-sm">
                <InfoIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="font-medium">{title}</span>
                  {title !== serverText(f.message) && <span className="block text-muted-foreground">{serverText(f.message)}</span>}
                </span>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}

function CheckSection({ token }: { token: Token }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="check-heading">
      <div className="flex items-center justify-between gap-2">
        <h3 id="check-heading" className="text-sm font-semibold">
          {t("tokens.check.title")}
        </h3>
        <SourcesGear section="checkers" />
      </div>
      <ContractCheck token={token} />
    </section>
  );
}

/** Whether it can be bought: one usual buy asked now, or the whole ladder, each size shown as it is answered. */
function AvailabilitySection({ token }: { token: Token }) {
  const t = useT();
  const quick = useAvailabilityCheck(token.chain, token.address, "quick", { read: true });
  const full = useAvailabilityCheck(token.chain, token.address, "full", { read: true });
  const { profile } = useLiquidityLookup([token])(token.chain, token.address);
  const summary =
    (full.check?.availability?.checkedAt ?? "") > (quick.check?.availability?.checkedAt ?? "") ? full.check?.availability : quick.check?.availability;
  const pending = quick.pending || full.pending;
  const steps = full.pending ? (full.check?.steps ?? []) : null;
  const shown = profile && steps ? { ...profile, steps, testedUpToUsd: steps.at(-1)?.usd ?? null, checkedAt: new Date().toISOString() } : profile;
  const button = (check: typeof quick, text: string) => (
    <Button variant="outline" size="sm" aria-disabled={pending} onClick={() => !pending && void checkAndTell(t, token.symbol, check.start)}>
      {text}
    </Button>
  );
  return (
    <section className="flex flex-col gap-3" aria-labelledby="availability-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="availability-heading" className="text-sm font-semibold">
          {t("tokens.table.availability")}
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {button(quick, t("tokens.availability.checkNow"))}
          {button(full, t("tokens.availability.measure"))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" role="status">
        {pending ? (
          <>
            <Spinner aria-hidden="true" className="size-3.5 text-muted-foreground" />
            {pendingLabel(t, (quick.pending ? quick : full).check?.wait)}
            {steps && ` · ${t("tokens.availability.measured", { n: steps.length, of: LIQUIDITY_LADDER_USD.length })}`}
          </>
        ) : quick.check ? (
          <>
            <TradingStatusBadge summary={summary} />
            <span className="text-muted-foreground">{checkDetail(t, summary)}</span>
          </>
        ) : (
          quick.lost && <RetryLine text={t("tokens.availability.lost")} onRetry={() => void quick.reread()} />
        )}
      </div>
      {shown && shown.steps.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3 text-xs">
          <LiquidityTable profile={shown} marked={false} />
        </div>
      )}
    </section>
  );
}

const checkOf = (token: Token) => token.market?.priceCheck?.status;

/** What a holding of it counts as, and what it was last quoted at; a warning when its DEX price isn't believed. */
function Pricing({ token }: { token: Token }) {
  const t = useT();
  const p = token.pricing;
  const status = checkOf(token);
  const seen = token.market?.priceCheck?.seenUsd;
  return (
    <>
      {(status === "conflict" || status === "unproven") && (
        <Alert variant="warning" icon={<TriangleAlertIcon />}>
          <AlertDescription>
            {t(`prices.warning.${status}`)}
            {seen != null && ` ${t("prices.seen", { price: formatPriceUsd(seen) })}`}
          </AlertDescription>
        </Alert>
      )}
      {p && (
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border">
          <Metric label={t("prices.value")} value={formatPriceUsd(p.valueUsd)} hint={t(`prices.basis.${p.basis ?? "none"}`)} />
          <Metric
            label={t("prices.quotes")}
            value={p.buyUsd === null ? "—" : `${formatPriceUsd(p.buyUsd)} / ${formatPriceUsd(p.sellUsd)}`}
            hint={p.quotedAt && p.sizeUsd !== null ? t("prices.quotedAt", { size: formatUsd(p.sizeUsd), when: timeAgo(p.quotedAt) }) : t("prices.notQuoted")}
          />
        </dl>
      )}
    </>
  );
}

function StockSection({ token }: { token: Token }) {
  const t = useT();
  const s = token.stock;
  if (!s) return null;
  const dex = token.market?.priceUsd ?? null;
  const premium = stockPremiumPct(token);
  const tone = premium === null ? "" : Math.abs(premium) >= 5 ? "text-danger" : Math.abs(premium) >= 2 ? "text-warning" : "";
  return (
    <section className="flex flex-col gap-3" aria-labelledby="stock-heading">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 id="stock-heading" className="text-sm font-semibold">
          {t("tokens.dialog.stockTitle")}
        </h3>
        <a
          href={PROVIDER_URL[s.provider]}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          {t("tokens.dialog.issuerLink", { issuer: PROVIDER_NAME[s.provider] })}
          <ExternalLinkIcon className="size-3" aria-hidden="true" />
        </a>
      </div>
      {s.halted && (
        <Alert variant="danger" icon={<TriangleAlertIcon />}>
          <AlertDescription>{t("tokens.dialog.halted")}</AlertDescription>
        </Alert>
      )}
      {s.unlistedSince && (
        <Alert variant="warning" icon={<TriangleAlertIcon />}>
          <AlertDescription className="break-words">
            {t("tokens.dialog.unlisted", { date: formatDate(s.unlistedSince) })} {s.movedTo && t("tokens.dialog.movedTo", { address: s.movedTo })}
          </AlertDescription>
        </Alert>
      )}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border">
        <Metric
          label={t("tokens.dialog.sharePrice")}
          value={formatPriceUsd(s.referencePriceUsd)}
          hint={s.referenceAt ? t("tokens.dialog.providerQuote", { when: timeAgo(s.referenceAt) }) : t("tokens.dialog.noQuote")}
        />
        <Metric label={t("tokens.dialog.tokenPrice")} value={formatPriceUsd(dex)} hint={t(`prices.status.${checkOf(token) ?? "none"}`)} />
        <Metric
          label={t("tokens.dialog.premium")}
          value={<span className={tone}>{premium === null ? "—" : formatPct(premium, { sign: true })}</span>}
          hint={premium === null ? t("tokens.dialog.needsBoth") : premium >= 0 ? t("tokens.dialog.above") : t("tokens.dialog.below")}
        />
        <Metric label={t("tokens.dialog.provider")} value={PROVIDER_NAME[s.provider]} hint={s.isin ? t("tokens.dialog.isin", { isin: s.isin }) : s.ticker} />
      </dl>
      {s.multiplier !== null && s.multiplier !== 1 && <p className="text-xs text-muted-foreground">{t("tokens.dialog.multiplier", { value: s.multiplier })}</p>}
      <p className="text-xs text-muted-foreground">{t("tokens.dialog.premiumNote")}</p>
    </section>
  );
}

function Body({ token }: { token: Token }) {
  const t = useT();
  const m = token.market;
  const screener = dexscreenerUrl(token.chain, token.address, m?.topPairUrl);
  const f = marketFigures(token);
  const note = useFigureNote();
  const change = f.change.value;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("tokens.dialog.contract")}</span>
            <Address value={token.address} chain={token.chain} kind="token" head={10} tail={8} />
          </div>
          {screener && (
            <Button asChild variant="outline" size="sm">
              <a href={screener} target="_blank" rel="noreferrer noopener">
                <ServiceIcon name="DexScreener" />
                DexScreener
                <ExternalLinkIcon data-icon="inline-end" />
              </a>
            </Button>
          )}
        </div>

        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-3">
          <Metric
            label={t("tokens.table.price")}
            value={<MarketValue figure={f.price} chain={token.chain} format={formatPriceUsd} />}
            hint={
              <>
                {change !== null && (
                  <span className={cn("block font-medium", toneOf(change))}>{t("tokens.dialog.change24h", { pct: formatPct(change, { sign: true }) })}</span>
                )}
                {note(f.price, token.chain)}
              </>
            }
          />
          <Metric label={t("tokens.dialog.liquidity")} value={formatCompactUsd(m?.liquidityUsd)} />
          <Metric
            label={t("tokens.dialog.volume")}
            value={<MarketValue figure={f.volume} chain={token.chain} format={formatCompactUsd} />}
            hint={note(f.volume, token.chain)}
          />
          <Metric
            label={t("tokens.dialog.marketCap")}
            value={<MarketValue figure={f.marketCap} chain={token.chain} format={formatCompactUsd} />}
            hint={
              f.fdvUsd !== null && f.fdvUsd !== f.marketCap.value
                ? t("tokens.dialog.fdvHint", { value: formatCompactUsd(f.fdvUsd) })
                : note(f.marketCap, token.chain)
            }
          />
          <Metric
            label={t("tokens.dialog.pairAge")}
            value={formatAge(m?.pairCreatedAt)}
            hint={m?.pairCreatedAt ? t("tokens.dialog.since", { date: formatDate(m.pairCreatedAt) }) : undefined}
          />
          <Metric label={t("tokens.dialog.marketData")} value={m ? timeAgo(m.updatedAt) : "—"} hint={t("tokens.dialog.lastUpdate")} />
        </dl>
        <Pricing token={token} />
        {!m && !token.quote && <p className="text-sm text-muted-foreground">{t("tokens.dialog.noMarket")}</p>}
        {isThinLiquidity(token) && (
          <Alert variant="warning" icon={<TriangleAlertIcon />}>
            <AlertDescription>{t("pickers.thinLiquidity")}</AlertDescription>
          </Alert>
        )}
      </div>

      {token.stock && (
        <>
          <Separator />
          <StockSection token={token} />
        </>
      )}
      <Separator />
      <AvailabilitySection token={token} />
      <Separator />
      <NotesSection token={token} />
      {token.chain !== "mock" && (
        <>
          <Separator />
          <CheckSection token={token} />
        </>
      )}
      <Separator />

      <section aria-labelledby="meta-heading">
        <h3 id="meta-heading" className="sr-only">
          {t("tokens.dialog.sourcesAndTags")}
        </h3>
        <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <dt className="text-xs text-muted-foreground">{t("tokens.dialog.sources")}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {token.sources.length ? (
                token.sources.map((s) => (
                  <Badge key={s} variant="outline">
                    {s}
                  </Badge>
                ))
              ) : (
                <span className="text-sm text-muted-foreground">{t("tokens.dialog.noneRecorded")}</span>
              )}
            </dd>
          </div>
          <div className="flex flex-col gap-1.5">
            <dt className="text-xs text-muted-foreground">{t("tokens.dialog.tags")}</dt>
            <dd className="flex flex-wrap gap-1.5">
              {token.tags.length ? (
                token.tags.map((tag) => (
                  <Badge key={tag} variant="secondary">
                    {tag}
                  </Badge>
                ))
              ) : (
                <span className="text-sm text-muted-foreground">{t("tokens.dialog.noTags")}</span>
              )}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );
}

export function TokenDialog({ chain, address, onClose }: { chain: ChainKey | null; address: string | null; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const query = useToken(chain ?? undefined, address ?? undefined);
  const refresh = useRefreshToken();
  const favorite = useToggleFavorite();
  const token = query.data;

  return (
    <Modal
      open={Boolean(chain && address)}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={
        token ? (
          <span className="flex items-center gap-3 text-xl">
            <TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="xl" />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="flex items-center gap-1.5">
                {token.symbol}
                {token.verified && <BadgeCheckIcon className="size-4 text-info" aria-label={t("tokens.dialog.verifiedToken")} />}
              </span>
              <span className="truncate text-sm font-normal text-muted-foreground">{token.name}</span>
            </span>
          </span>
        ) : query.isError ? (
          t("tokens.dialog.unavailable")
        ) : (
          t("tokens.dialog.loadingToken")
        )
      }
      toolbar={
        token && (
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <ChainBadge chain={token.chain} />
              {token.rank !== null && (
                <Badge variant="neutral" className="tabular-nums" title={t("pickers.rankTitle", { rank: token.rank })}>
                  #{token.rank}
                </Badge>
              )}
              <StockBadges token={token} />
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={token.favorite}
              aria-label={token.favorite ? t("tokens.dialog.favorite") : t("tokens.dialog.addFavorite")}
              onClick={() => favorite.mutate({ chain: token.chain, address: token.address, favorite: !token.favorite })}
            >
              <StarIcon data-icon="inline-start" className={cn(token.favorite && "fill-primary text-primary")} />
              <span className="max-sm:hidden">{token.favorite ? t("tokens.dialog.favorite") : t("tokens.dialog.addFavorite")}</span>
            </Button>
          </div>
        )
      }
      footer={
        token && (
          <>
            <Button
              variant="outline"
              disabled={refresh.isPending}
              onClick={() =>
                refresh.mutate(
                  { chain: token.chain, address: token.address },
                  {
                    onSuccess: (fresh) =>
                      toast.success(t("tokens.dialog.refreshed", { symbol: fresh.symbol }), {
                        description: fresh.risk ? t.plural("tokens.dialog.flagsFound", contractNotes(fresh.risk).length) : undefined,
                      }),
                  },
                )
              }
            >
              {refresh.isPending ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
              {t("tokens.dialog.refresh")}
            </Button>
            <Button onClick={() => void navigate(`/strategies/baskets?new=1&chain=${token.chain}&token=${encodeURIComponent(token.address)}`)}>
              {t("tokens.dialog.addToBasket")}
            </Button>
          </>
        )
      }
    >
      {query.isPending && (
        <div className="flex flex-col gap-4" role="status" aria-label={t("tokens.dialog.loadingToken")}>
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      )}
      {query.isError && !token && <ErrorState error={query.error} onRetry={() => void query.refetch()} />}
      {token && <Body token={token} />}
    </Modal>
  );
}
