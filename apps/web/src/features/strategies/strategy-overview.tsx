import { useEffect, useRef, useState, type Ref } from "react";
import { ArrowLeftIcon, ArrowRightIcon, CalendarClockIcon, ChevronDownIcon, ClockIcon, CircleDollarSignIcon, InfoIcon, WalletIcon } from "lucide-react";
import { CASH, type SplitPreview, type Basket, type Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChainBadge } from "@/components/common/chain-badge";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import { Hint } from "@/components/common/hint";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenIcon } from "@/components/common/token-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { useAddressBook } from "@/hooks/use-address-book";
import { useNextSplit, useStrategyReadiness } from "@/hooks/use-strategies";
import { formatDateTime, formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { BasketHistory } from "./basket-history";
import { activeBasketOf, BasketMix, tokenChain } from "./basket-mix";
import { onTargetText, speedWord } from "./holdings-table";
import { deliveryTargets } from "./lane-model";
import { LaneMap } from "./lane-map";
import { LaneMoves } from "./lane-moves";
import { LaneProposalNotice } from "./lane-proposal";
import { LaneStuckNotice } from "./lane-transit";
import { LaneState } from "./lane-state";
import { LastBuys } from "./last-buys";
import { nextBuyLabel, nextBuyShape, potProgress } from "./overview-model";
import { StrategyHealth } from "./strategy-health";
import { StrategyTransfers } from "./strategy-transfers";
import { StrategyPreview } from "./strategy-preview";
import { isClosing, potTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { nextRunLine } from "./run-time";
import { scheduleWords } from "./strategy-words";
import { TokenReadiness } from "./token-readiness";

const BLOCK = "flex min-w-0 flex-col gap-3";
const PANEL = "min-w-0 rounded-2xl bg-card p-4 ring-1 ring-foreground/5 sm:px-5";
const TITLE = "text-base font-semibold tracking-tight text-foreground";

function Balance({ strategy: s }: { strategy: Strategy }) {
  const t = useT();
  const target = potTarget(s);
  const pot = s.state.potUsd ?? 0;
  const progress = potProgress(pot, target);
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
        <WalletIcon className="size-4" aria-hidden="true" />
        <Hint term="pot">{t("strategies.status.pot")}</Hint>
      </div>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground tabular-nums">
        <span className="text-3xl font-semibold tracking-tight text-foreground wrap-anywhere">{formatUsd(pot)}</span>
        {s.lanes.length > 0 && <span>{t("strategies.lanes.acrossChains")}</span>}
        {target !== null && <span>{t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>}
      </p>
      {progress && target !== null && (
        <Progress
          value={progress.pct}
          className="mt-2 h-1.5"
          aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
        />
      )}
      {s.state.pot.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1.5 text-sm" aria-label={t("strategies.status.pot")}>
          {s.state.pot.map((p) => (
            <li key={`${p.chain ?? ""}:${p.asset}`} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
              <TokenAmount chain={p.chain ?? s.chain} asset={p.asset} amount={p.amount} className="flex-wrap wrap-anywhere" />
              {p.chain && <ChainBadge chain={p.chain} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Timing({ strategy: s }: { strategy: Strategy }) {
  const t = useT();
  const next = s.enabled && !isClosing(s) && s.state.nextRunAt ? nextRunLine(s.state.nextRunAt, s.schedule) : null;
  const schedule = scheduleWords(s.schedule, s.lanes.length > 0);
  return (
    <div className="min-w-0 text-sm wrap-anywhere tabular-nums">
      <p className="flex items-center gap-1.5 font-medium text-muted-foreground">
        <CalendarClockIcon className="size-4 shrink-0" aria-hidden="true" />
        {t(next ? "strategies.status.nextBatch" : "strategies.overview.mode")}
      </p>
      <p className="mt-2 text-sm font-semibold leading-snug sm:text-base">{next ?? schedule}</p>
      {next && <p className="mt-1.5 text-muted-foreground max-sm:text-xs">{schedule}</p>}
      {s.state.nextBasketAt && (
        <p className="mt-1.5 text-muted-foreground">
          {t("strategies.status.nextSwitch")} · {formatDateTime(s.state.nextBasketAt)}
        </p>
      )}
    </div>
  );
}

function StrategySummary({ strategy, baskets }: { strategy: Strategy; baskets: Basket[] }) {
  return (
    <div className={cn(PANEL, "flex flex-col gap-4")}>
      <div className="grid grid-cols-[minmax(0,4fr)_minmax(0,5fr)] gap-2 sm:gap-6">
        <Balance strategy={strategy} />
        <Timing strategy={strategy} />
      </div>
      {strategy.enabled && strategy.state.lanes.length === 0 && strategy.state.waitingReason && (
        <p className="flex items-start gap-2 rounded-xl bg-muted/60 p-2.5 text-sm wrap-anywhere">
          <ClockIcon className="mt-0.5 size-4 shrink-0 text-info" aria-hidden="true" />
          {serverText(strategy.state.waitingReason)}
        </p>
      )}
      <LaneState strategy={strategy} basket={activeBasketOf(strategy, baskets)} />
      <LaneStuckNotice strategyId={strategy.id} />
      <LaneProposalNotice strategyId={strategy.id} />
    </div>
  );
}

/** The split is a model before quotes and fees. An asset can have a share and still be deferred at execution. */
function SplitRows({ strategy, basket, preview }: { strategy: Strategy; basket: Basket | undefined; preview: SplitPreview }) {
  const t = useT();
  const { bought, equalBps } = nextBuyShape(preview.rows);
  const readiness = useStrategyReadiness(strategy.id);
  const [expanded, setExpanded] = useState(false);
  const limit = 4;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-sm">
        <span className="font-medium text-muted-foreground">{t("strategies.overview.estimate")}</span>
        <span className="text-lg font-semibold tracking-tight tabular-nums">{preview.batchUsd === null ? "—" : formatUsd(preview.batchUsd)}</span>
      </div>
      <ul
        aria-label={t("strategies.overview.estimate")}
        className="grid grid-cols-[minmax(0,auto)_minmax(2rem,1fr)_auto] items-center gap-x-3 gap-y-2.5 text-sm tabular-nums"
      >
        {bought.slice(0, expanded ? undefined : limit).map((r) => {
          const state = readiness.data?.assets.find((a) => a.token === r.token)?.state;
          const held = state && state !== "ready" ? state : null;
          return (
            <li key={r.token} className="col-span-full grid grid-cols-subgrid items-center">
              <span className="flex min-w-0 items-center gap-2 font-medium wrap-anywhere">
                {r.token === CASH ? (
                  <CircleDollarSignIcon className="size-6 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <TokenIcon chain={tokenChain(strategy, basket, r.token)} asset={r.token} symbol={r.symbol} size="md" />
                )}
                <span>
                  {nextBuyLabel(r, t("baskets.bar.stablecoins"))}
                  {held && <span className="block text-xs font-normal text-muted-foreground">{t(`strategies.readiness.label.${held}`)}</span>}
                </span>
              </span>
              <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn("block h-full rounded-full", held ? "bg-muted-foreground/50" : "bg-chart-3")}
                  style={{ width: `${r.nextShareBps / 100}%` }}
                />
              </span>
              <span className="text-right font-medium">{formatPct(r.nextShareBps / 100, { digits: r.nextShareBps % 100 === 0 ? 0 : 2 })}</span>
            </li>
          );
        })}
      </ul>
      {bought.length > limit && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full text-muted-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("strategies.overview.collapse")
            : equalBps === null
              ? t("strategies.cards.more", { count: bought.length - limit })
              : t.plural("strategies.overview.equalSplit", bought.length, { pct: formatPct(equalBps / 100, { digits: equalBps % 100 === 0 ? 0 : 1 }) })}
          <ChevronDownIcon className={cn(expanded && "rotate-180")} aria-hidden="true" />
        </Button>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{t("strategies.overview.estimateNote")}</p>
    </div>
  );
}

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
  const p = split.data;
  const basket = baskets.find((b) => b.id === p?.basketId) ?? activeBasketOf(strategy, baskets);
  const target = p ? onTargetText(p, t) : null;
  return (
    <section aria-label={t("strategies.overview.nextBuy")} className={cn(PANEL, BLOCK, "gap-4")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <Heading className={TITLE}>{t("strategies.overview.nextBuy")}</Heading>
          {basket && <p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">{basket.name}</p>}
        </div>
        <Button
          ref={previewTrigger}
          variant="secondary"
          className="h-auto min-h-9 max-w-full bg-primary/10 py-2 text-link whitespace-normal hover:bg-primary/15"
          onClick={onPreview}
        >
          {t("strategies.overview.previewNext")}
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </div>
      {split.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : !p || !p.rows.some((r) => r.nextShareBps > 0) ? (
        <p className="text-sm text-muted-foreground">{t("strategies.overview.nextBuyUnknown")}</p>
      ) : (
        <SplitRows key={p.basketId} strategy={strategy} basket={basket} preview={p} />
      )}
      <ExpandableDetails
        summary={t("strategies.overview.basketDetails")}
        summaryClassName="min-h-9 rounded-lg bg-muted/60 px-3 font-medium text-foreground hover:bg-muted"
      >
        <div className="flex flex-col gap-4">
          {p && (
            <p className="text-sm text-muted-foreground">
              {t("strategies.overview.catchUp", { speed: speedWord(p.catchUpBps, t) })}
              {target && ` · ${target}`}
            </p>
          )}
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
    <section aria-label={t("strategies.overview.summary")} className="@container/strategy flex min-w-0 flex-col gap-4">
      <StrategyHealth strategyId={strategy.id} className={PANEL} />
      <div className="grid min-w-0 items-start gap-4 @min-[46rem]/strategy:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="contents @min-[46rem]/strategy:flex @min-[46rem]/strategy:min-w-0 @min-[46rem]/strategy:flex-col @min-[46rem]/strategy:gap-4">
          <StrategySummary strategy={strategy} baskets={baskets} />
          <div className="order-2 min-w-0">
            <NextBuy strategy={strategy} baskets={baskets} onPreview={() => showPreview(true)} previewTrigger={previewTrigger} />
          </div>
          <div className={cn(PANEL, "order-4")}>
            <DeliveryCard strategy={strategy} />
          </div>
        </div>
        <div className="contents @min-[46rem]/strategy:flex @min-[46rem]/strategy:min-w-0 @min-[46rem]/strategy:flex-col @min-[46rem]/strategy:gap-4">
          <section aria-label={t("strategies.readiness.title")} className={cn(PANEL, "order-1")}>
            <TokenReadiness strategy={strategy} />
          </section>
          <div className={cn(PANEL, "order-2 flex flex-col gap-4 empty:hidden")}>
            <LaneMoves strategy={strategy} />
            <StrategyTransfers strategy={strategy} />
          </div>
          <section aria-label={t("strategies.cards.lastBuys")} className={cn(PANEL, "order-3")}>
            <LastBuys strategy={strategy} showBatch className="[&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight [&_h3]:text-foreground" />
          </section>
        </div>
      </div>
    </section>
  );
}
