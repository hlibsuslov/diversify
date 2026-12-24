import { useEffect, useRef, type Ref } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CircleCheckIcon, CircleDollarSignIcon, InfoIcon, WalletIcon } from "lucide-react";
import { CASH, itemChain, type Basket, type Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChainBadge } from "@/components/common/chain-badge";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import { FinancialStatus } from "@/components/common/financial-status";
import { Hint } from "@/components/common/hint";
import { AssetSymbol, TokenAmount } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { TokenStack } from "@/components/common/token-stack";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { useAddressBook } from "@/hooks/use-address-book";
import { useNextSplit, useStrategyReadiness } from "@/hooks/use-strategies";
import { formatDateTime, formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { BasketHistory } from "./basket-history";
import { activeBasketOf, BasketMix } from "./basket-mix";
import { onTargetText, speedWord } from "./holdings-table";
import { deliveryTargets } from "./lane-model";
import { LaneMap } from "./lane-map";
import { LaneMoves } from "./lane-moves";
import { LaneProposalNotice } from "./lane-proposal";
import { LaneStuckNotice } from "./lane-transit";
import { LaneState } from "./lane-state";
import { LastBuys } from "./last-buys";
import { nextBuyLabel, nextBuyShape, potProgress, strategyActivity } from "./overview-model";
import { StockPolicyLine } from "./stock-policy-line";
import { StrategyHealth } from "./strategy-health";
import { StrategyTransfers } from "./strategy-transfers";
import { StrategyPreview } from "./strategy-preview";
import { isClosing, potTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { nextRunLine } from "./run-time";
import { scheduleWords } from "./strategy-words";
import { TokenReadiness } from "./token-readiness";

const BLOCK = "flex min-w-0 flex-col gap-3";
const SECTION_LINE = "border-t border-border/70 pt-4";
const COLUMN_LINE =
  "border-t border-border/70 pt-4 @min-[44rem]/strategy:border-t-0 @min-[44rem]/strategy:border-l @min-[44rem]/strategy:pt-0 @min-[44rem]/strategy:pl-6";

/** One short figure of the summary strip. */
function Metric({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm wrap-anywhere text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-2xl leading-tight font-semibold tracking-tight wrap-anywhere tabular-nums">{children}</dd>
    </div>
  );
}

function AssetPreview({ chainOf, assets }: { chainOf: (token: string) => Strategy["chain"]; assets: readonly { token: string; symbol?: string | null }[] }) {
  const t = useT();
  const limit = 3;
  const remaining = assets.length - limit;
  return (
    <ul
      aria-label={t("strategies.overview.assets")}
      className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 text-xs font-medium tracking-normal text-foreground"
    >
      {assets.slice(0, limit).map(({ token, symbol }) => (
        <li key={token} className="min-w-0">
          {token === CASH ? (
            <span className="inline-flex items-center gap-1.5">
              <CircleDollarSignIcon aria-hidden="true" className="size-5 shrink-0" />
              {t("baskets.bar.stablecoins")}
            </span>
          ) : symbol ? (
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <TokenIcon chain={chainOf(token)} asset={token} symbol={symbol} size="sm" />
              <span>{symbol}</span>
            </span>
          ) : (
            <AssetSymbol chain={chainOf(token)} asset={token} className="min-w-0" />
          )}
        </li>
      ))}
      {remaining > 0 && (
        <li className="text-[0.6875rem] font-normal text-muted-foreground">
          <span aria-hidden="true">+{remaining}</span>
          <span className="sr-only">{t("strategies.cards.more", { count: remaining })}</span>
        </li>
      )}
    </ul>
  );
}

/**
 * The strategy in a few seconds: money collected, tokens ready to buy, how many assets, how it buys; whether it runs and when the
 * next buy is; the engine's own reason for waiting only on request.
 */
function StrategySummary({ strategy, baskets }: { strategy: Strategy; baskets: Basket[] }) {
  const t = useT();
  const rich = useRich();
  const { state } = strategy;
  const readiness = useStrategyReadiness(strategy.id);
  const target = potTarget(strategy);
  const pot = state.potUsd ?? 0;
  const progress = potProgress(pot, target);
  const ready = readiness.data ? readiness.data.assets.filter((a) => a.state === "ready").length : null;
  const basket = activeBasketOf(strategy, baskets);
  const assets = readiness.data?.assets ?? basket?.items;
  /** A token of a basket with lanes may be on another chain than the strategy's own. */
  const chainOf = (token: string) => {
    const item = basket?.items.find((i) => i.token === token);
    return basket && item ? itemChain(item, basket) : strategy.chain;
  };
  const total = assets?.length ?? null;
  const status = strategyActivity({ enabled: strategy.enabled, closing: isClosing(strategy), potUsd: pot, waitingReason: state.waitingReason });
  // Without a date the schedule is all there is to say, and "Buys" above has said it.
  const next = strategy.enabled && state.nextRunAt ? nextRunLine(state.nextRunAt, strategy.schedule) : null;
  return (
    <section aria-label={t("strategies.overview.summary")} className="flex min-w-0 flex-col gap-3.5">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pb-2 @min-[44rem]/strategy:grid-cols-[1.2fr_0.9fr_1fr_1.25fr] @min-[44rem]/strategy:gap-x-6">
        <Metric label={<Hint term="pot">{t("strategies.status.pot")}</Hint>}>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-3xl font-semibold tracking-tight">{formatUsd(pot)}</span>
            {strategy.lanes.length > 0 && (
              <span className="text-sm font-medium tracking-normal text-muted-foreground">{t("strategies.lanes.acrossChains")}</span>
            )}
            {target !== null && (
              <span className="text-sm font-medium tracking-normal text-muted-foreground">
                {t("strategies.status.ofTarget", { target: formatUsd(target) })}
              </span>
            )}
          </div>
          {progress && target !== null && (
            <Progress
              value={progress.pct}
              className="mt-2.5 max-w-44"
              aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
            />
          )}
        </Metric>
        <Metric label={t("strategies.overview.readyToBuy")}>
          {ready === null || total === null ? (
            readiness.isPending ? (
              <Skeleton className="h-6 w-12" />
            ) : (
              "—"
            )
          ) : total === 0 ? (
            <span className="text-sm font-normal text-muted-foreground">—</span>
          ) : (
            <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-normal tracking-normal text-muted-foreground">
              <span>
                {rich("strategies.overview.readyCount", {
                  ready: <span className="text-2xl font-semibold tracking-tight text-foreground">{ready}</span>,
                  total,
                })}
              </span>
              {ready === total && <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0 self-center text-success" />}
            </span>
          )}
        </Metric>
        <Metric label={t("strategies.overview.assets")}>
          {assets && assets.length > 0 ? (
            <AssetPreview chainOf={chainOf} assets={assets} />
          ) : (
            <span className="text-sm font-normal text-muted-foreground">{assets ? t("home.brief.noBasket") : "—"}</span>
          )}
        </Metric>
        <Metric label={t("strategies.overview.mode")}>
          <span className="block text-base leading-snug font-semibold tracking-normal">{scheduleWords(strategy.schedule, strategy.lanes.length > 0)}</span>
        </Metric>
      </dl>
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
        <FinancialStatus state={status}>
          {status === "paused" ? t(isClosing(strategy) ? "strategies.close.closing" : "home.brief.paused") : t(`strategies.overview.status.${status}`)}
        </FinancialStatus>
        <dl className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
          {next && (
            <div className="flex flex-wrap items-baseline gap-x-1.5">
              <dt className="text-muted-foreground">{t("strategies.status.nextBatch")}</dt>
              <dd className="font-medium tabular-nums">{next}</dd>
            </div>
          )}
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <dt className="text-muted-foreground">{t("strategies.status.lastBatch")}</dt>
            <dd className="font-medium tabular-nums">{state.lastBatchAt ? formatDateTime(state.lastBatchAt) : t("strategies.status.noneYet")}</dd>
          </div>
          {state.nextBasketAt && (
            <div className="flex flex-wrap items-baseline gap-x-1.5">
              <dt className="text-muted-foreground">{t("strategies.status.nextSwitch")}</dt>
              <dd className="font-medium tabular-nums">{formatDateTime(state.nextBasketAt)}</dd>
            </div>
          )}
        </dl>
      </div>
      <StockPolicyLine strategy={strategy} baskets={baskets} className="text-sm" />
      <LaneState strategy={strategy} basket={basket} />
      <LaneStuckNotice strategyId={strategy.id} />
      <LaneProposalNotice strategyId={strategy.id} />
      <LaneMoves strategy={strategy} />
      <StrategyTransfers strategy={strategy} />
      {(state.pot.length > 0 || state.waitingReason) && (
        <div className="flex min-w-0 flex-wrap items-start gap-x-5 gap-y-2">
          {state.pot.length > 0 && (
            <ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1.5 text-sm" aria-label={t("strategies.status.pot")}>
              {state.pot.map((p) => (
                <li key={`${p.chain ?? ""}:${p.asset}`} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                  <TokenAmount chain={p.chain ?? strategy.chain} asset={p.asset} amount={p.amount} className="flex-wrap wrap-anywhere" />
                  {p.chain && <ChainBadge chain={p.chain} />}
                </li>
              ))}
            </ul>
          )}
          {state.waitingReason && (
            <ExpandableDetails
              summary={t("wallets.transfer.technicalDetails")}
              className="ms-auto min-w-0 max-w-full open:basis-full"
              summaryClassName="ml-auto w-fit max-w-full"
            >
              <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{serverText(state.waitingReason)}</p>
            </ExpandableDetails>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What the next buy does: its amount, the tokens as icons, and the split in one line ("20 assets · 5% each") or as a compact bar
 * when the shares differ. The basket's full list and history on request; the dry run is one link away.
 */
function NextBuy({
  strategy,
  baskets,
  onPreview,
  previewTrigger,
}: {
  strategy: Strategy;
  baskets: Basket[];
  onPreview: () => void;
  previewTrigger: Ref<HTMLButtonElement>;
}) {
  const t = useT();
  const split = useNextSplit(strategy.id);
  const basket = activeBasketOf(strategy, baskets);
  const p = split.data;
  const { bought, equalBps } = nextBuyShape(p?.rows ?? []);
  const target = p ? onTargetText(p, t) : null;
  return (
    <section aria-label={t("strategies.overview.nextBuy")} className={BLOCK}>
      <div className="flex min-w-0 flex-col gap-1">
        <Heading className="text-base text-foreground">{t("strategies.overview.nextBuy")}</Heading>
        {basket && <p className="wrap-anywhere text-sm text-muted-foreground">{basket.name}</p>}
      </div>
      {split.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : !p || bought.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("strategies.overview.nextBuyUnknown")}</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-3xl leading-none font-semibold tracking-tight tabular-nums">{p.batchUsd === null ? "—" : formatUsd(p.batchUsd)}</p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <TokenStack chain={strategy.chain} tokens={bought.map((r) => r.token)} max={6} size="sm" />
            <p className="text-sm text-muted-foreground tabular-nums">
              {equalBps !== null
                ? t.plural("strategies.overview.equalSplit", bought.length, { pct: formatPct(equalBps / 100, { digits: equalBps % 100 === 0 ? 0 : 1 }) })
                : t.plural("strategies.overview.assetsCount", bought.length)}
            </p>
          </div>
          {equalBps === null && bought.length > 1 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex h-2 gap-px overflow-hidden rounded-full" aria-hidden="true">
                {bought.map((r, i) => (
                  <span
                    key={r.token}
                    className={i === 0 ? "bg-primary" : i === 1 ? "bg-chart-3" : i === 2 ? "bg-chart-2" : "bg-chart-4"}
                    style={{ width: `${r.nextShareBps / 100}%` }}
                  />
                ))}
              </div>
              <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
                {bought.slice(0, 3).map((r) => (
                  <span key={r.token}>
                    <span className="font-medium text-foreground">{nextBuyLabel(r, t("baskets.bar.stablecoins"))}</span>{" "}
                    {formatPct(r.nextShareBps / 100, { digits: 0 })}
                  </span>
                ))}
                {bought.length > 3 && <span>{t("strategies.cards.more", { count: bought.length - 3 })}</span>}
              </p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {t("strategies.overview.catchUp", { speed: speedWord(p.catchUpBps, t) })}
            {target && ` · ${target}`}
          </p>
        </div>
      )}
      <Button ref={previewTrigger} variant="link" size="sm" className="h-auto self-start p-0" onClick={onPreview}>
        {t("strategies.overview.previewNext")}
        <ArrowRightIcon data-icon="inline-end" />
      </Button>
      <ExpandableDetails summary={t("strategies.overview.basketDetails")} className="border-t pt-3">
        <div className="flex flex-col gap-4">
          <BasketMix strategy={strategy} baskets={baskets} limit={50} heading={false} summarizeEven={false} />
          <LaneMap strategy={strategy} baskets={baskets} />
          <BasketHistory strategy={strategy} />
        </div>
      </ExpandableDetails>
    </section>
  );
}

/** Where the bought tokens end up: this wallet, or another one, with how they get there in a word and the details in a tooltip. */
function DeliveryCard({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const book = useAddressBook();
  const dest = strategy.destination;
  if (dest.mode === "hold")
    return (
      <section aria-label={t("strategies.destination.title")} className="flex min-w-0 items-start gap-2.5">
        <WalletIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <Heading className="font-normal">{t("strategies.destination.title")}</Heading>
          <p className="text-sm font-medium">{t("strategies.destination.hold")}</p>
        </div>
      </section>
    );
  const targets = deliveryTargets(strategy).map((target) => ({
    ...target,
    saved: book.data?.find((a) => a.address.toLowerCase() === target.address.toLowerCase()),
  }));
  const [first] = targets;
  return (
    <section aria-label={t("strategies.destination.title")} className={BLOCK}>
      <div className="flex items-center gap-3">
        <WalletForwardIcon className="size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col">
          <Heading>{t("strategies.destination.title")}</Heading>
          <p className="text-sm font-medium">{t("strategies.overview.deliveredElsewhere")}</p>
        </div>
      </div>
      <dl className="flex flex-col gap-2 text-sm">
        {targets.length > 1 ? (
          // One address per chain family: each row names the chains it serves.
          targets.map((target) => (
            <div key={target.address} className="flex items-center justify-between gap-3">
              <dt className="min-w-0 truncate text-muted-foreground">{target.label}</dt>
              <dd className="flex min-w-0 items-center gap-1.5 font-medium" title={target.address}>
                {target.saved && <DestinationAvatar label={target.saved.label} icon={target.saved.icon} size="xs" />}
                <span className="truncate">{target.saved?.label ?? shortMiddle(target.address, 6, 5)}</span>
                <CopyButton value={target.address} label={t("explorer.copyAddress")} />
              </dd>
            </div>
          ))
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">{t("strategies.preview.delivery.recipient")}</dt>
              <dd className="flex min-w-0 items-center gap-1.5 font-medium">
                {first?.saved && <DestinationAvatar label={first.saved.label} icon={first.saved.icon} size="xs" />}
                <span className="truncate">{first?.saved?.label ?? shortMiddle(dest.address, 6, 5)}</span>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">{t("strategies.overview.address")}</dt>
              <dd className="flex items-center gap-0.5 font-mono text-xs" title={dest.address}>
                {shortMiddle(dest.address, 6, 5)}
                <CopyButton value={dest.address} label={t("explorer.copyAddress")} />
              </dd>
            </div>
          </>
        )}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("strategies.overview.delivery")}</dt>
          <dd className="flex min-w-0 items-center gap-1">
            <span className="truncate">{t(`strategies.destination.delivery.${dest.delivery}`)}</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={t(`strategies.destination.delivery.summary.${dest.delivery}`)}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <InfoIcon className="size-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-64 text-left leading-snug">{t(`strategies.destination.delivery.summary.${dest.delivery}`)}</TooltipContent>
            </Tooltip>
          </dd>
        </div>
      </dl>
    </section>
  );
}

interface Props {
  strategy: Strategy;
  baskets: Basket[];
  previewOpen: boolean;
  onPreviewOpenChange: (open: boolean) => void;
  /** Settings were edited but not saved: the preview still shows the saved version. */
  dirty: boolean;
}

/** The strategy at a glance: the summary, the next buy, the latest buys, where they go, whether the basket is ready, and a dry run on request. */
export function StrategyOverview({ strategy, baskets, previewOpen, onPreviewOpenChange, dirty }: Props) {
  const t = useT();
  const backButton = useRef<HTMLButtonElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<"preview" | "trigger" | null>(null);
  useEffect(() => {
    const target = focusTarget.current;
    focusTarget.current = null;
    if (!previewOpen && target === "trigger") previewTrigger.current?.focus();
    if (previewOpen && (target === "preview" || document.activeElement?.getAttribute("role") !== "tab")) {
      backButton.current?.focus();
    }
  }, [previewOpen]);

  function showPreview(open: boolean) {
    focusTarget.current = open ? "preview" : "trigger";
    onPreviewOpenChange(open);
  }

  if (previewOpen) {
    return (
      <section aria-label={t("strategies.overview.previewTitle")} className="@container/preview min-w-0">
        <Button ref={backButton} variant="ghost" size="sm" className="-ms-2 mb-2" onClick={() => showPreview(false)}>
          <ArrowLeftIcon data-icon="inline-start" />
          {t("common.back")}
        </Button>
        <StrategyPreview strategy={strategy} dirty={dirty} />
      </section>
    );
  }

  return (
    <div className="@container/strategy flex min-w-0 flex-col gap-5">
      <StrategySummary strategy={strategy} baskets={baskets} />
      <StrategyHealth strategyId={strategy.id} className={SECTION_LINE} />
      <div className={cn("grid min-w-0 gap-4 @min-[44rem]/strategy:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @min-[44rem]/strategy:gap-6", SECTION_LINE)}>
        <NextBuy strategy={strategy} baskets={baskets} onPreview={() => showPreview(true)} previewTrigger={previewTrigger} />
        <section aria-label={t("strategies.cards.lastBuys")} className={cn("min-w-0", COLUMN_LINE)}>
          <LastBuys
            strategy={strategy}
            className="[&_h3]:text-base [&_h3]:text-foreground"
            listClassName="[&_[data-slot=badge]]:gap-1.5 [&_[data-slot=badge]]:border-0 [&_[data-slot=badge]]:bg-transparent [&_[data-slot=badge]]:p-0 [&_[data-slot=badge]]:before:size-1.5 [&_[data-slot=badge]]:before:rounded-full [&_[data-slot=badge]]:before:bg-current"
          />
        </section>
      </div>
      <div
        className={cn("grid min-w-0 items-start gap-4 @min-[44rem]/strategy:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] @min-[44rem]/strategy:gap-6", SECTION_LINE)}
      >
        <section aria-label={t("strategies.readiness.title")} className="min-w-0">
          <TokenReadiness strategy={strategy} />
        </section>
        <div className={COLUMN_LINE}>
          <DeliveryCard strategy={strategy} />
        </div>
      </div>
    </div>
  );
}
