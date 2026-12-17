import { useEffect, useRef } from "react";
import { ArrowUpRightIcon, InfoIcon, WalletIcon, XIcon } from "lucide-react";
import type { Basket, Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CopyButton } from "@/components/common/copy-button";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import { FinancialStatus } from "@/components/common/financial-status";
import { Hint } from "@/components/common/hint";
import { TokenAmount } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { useAddressBook } from "@/hooks/use-address-book";
import { useNextSplit, useStrategyReadiness } from "@/hooks/use-strategies";
import { formatDateTime, formatPct, formatUsd, shortMiddle, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketHistory } from "./basket-history";
import { activeBasketOf, BasketMix } from "./basket-mix";
import { onTargetText, speedWord } from "./holdings-table";
import { LastBuys } from "./last-buys";
import { nextBuyShape, potProgress, strategyActivity } from "./overview-model";
import { StockPolicyLine } from "./stock-policy-line";
import { StrategyPreview } from "./strategy-preview";
import { isClosing, potTarget } from "./strategy-state";
import { Heading, IconTile } from "./strategy-ui";
import { scheduleWords } from "./strategy-words";
import { TokenReadiness } from "./token-readiness";

const CARD = "flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5";

/** One short figure of the summary strip. */
function Metric({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1 sm:border-l sm:pl-4 sm:first:border-l-0 sm:first:pl-0", className)}>
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="text-lg leading-tight font-semibold text-pretty tabular-nums">{children}</dd>
    </div>
  );
}

/**
 * The strategy in a few seconds: money collected, tokens ready to buy, how many assets, how it buys; whether it runs and when the
 * next buy is; the engine's own reason for waiting only on request.
 */
function SummaryCard({ strategy, baskets, assetCount }: { strategy: Strategy; baskets: Basket[]; assetCount: number | null }) {
  const t = useT();
  const { state } = strategy;
  const readiness = useStrategyReadiness(strategy.id);
  const target = potTarget(strategy);
  const pot = state.potUsd ?? 0;
  const progress = potProgress(pot, target);
  const ready = readiness.data ? readiness.data.assets.filter((a) => a.state === "ready").length : null;
  const total = readiness.data?.assets.length ?? assetCount;
  const status = strategyActivity({ enabled: strategy.enabled, closing: isClosing(strategy), potUsd: pot, waitingReason: state.waitingReason });
  const next = !strategy.enabled
    ? null
    : state.nextRunAt
      ? `${timeUntil(state.nextRunAt)} · ${formatDateTime(state.nextRunAt)}`
      : scheduleWords(strategy.schedule);
  return (
    <section aria-label={t("strategies.overview.summary")} className={cn(CARD, "gap-4")}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4 sm:gap-x-0">
        <Metric label={<Hint term="pot">{t("strategies.status.pot")}</Hint>}>
          {formatUsd(pot)}
          {target !== null && (
            <span className="block text-xs font-normal text-muted-foreground">{t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>
          )}
          {progress && target !== null && (
            <Progress
              value={progress.pct}
              className="mt-1.5 max-w-40"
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
          ) : (
            <>
              {ready}
              <span className="text-muted-foreground">/{total}</span>
            </>
          )}
        </Metric>
        <Metric label={t("strategies.overview.assets")}>{total ?? "—"}</Metric>
        <Metric label={t("strategies.overview.mode")}>
          <span className="text-sm font-medium">{scheduleWords(strategy.schedule)}</span>
        </Metric>
      </dl>
      <div className="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
        <FinancialStatus state={status}>
          {status === "paused" ? t(isClosing(strategy) ? "strategies.close.closing" : "home.brief.paused") : t(`strategies.overview.status.${status}`)}
        </FinancialStatus>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {next && (
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">{t("strategies.status.nextBatch")}</dt>
              <dd className="font-medium tabular-nums">{next}</dd>
            </div>
          )}
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">{t("strategies.status.lastBatch")}</dt>
            <dd className="font-medium tabular-nums">{state.lastBatchAt ? formatDateTime(state.lastBatchAt) : t("strategies.status.noneYet")}</dd>
          </div>
          {state.nextBasketAt && (
            <div className="flex gap-1.5">
              <dt className="text-muted-foreground">{t("strategies.status.nextSwitch")}</dt>
              <dd className="font-medium tabular-nums">{formatDateTime(state.nextBasketAt)}</dd>
            </div>
          )}
        </dl>
      </div>
      <StockPolicyLine strategy={strategy} baskets={baskets} className="text-sm" />
      {state.pot.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm" aria-label={t("strategies.status.pot")}>
          {state.pot.map((p) => (
            <li key={p.asset}>
              <TokenAmount chain={strategy.chain} asset={p.asset} amount={p.amount} />
            </li>
          ))}
        </ul>
      )}
      {state.waitingReason && (
        <ExpandableDetails summary={t("wallets.transfer.technicalDetails")} summaryClassName="text-xs">
          <p className="font-mono text-xs break-words text-muted-foreground [overflow-wrap:anywhere]">{state.waitingReason}</p>
        </ExpandableDetails>
      )}
    </section>
  );
}

/**
 * What the next buy does: its amount, the tokens as icons, and the split in one line ("20 assets · 5% each") or as a compact bar
 * when the shares differ. The basket's full list and history on request; the dry run is one link away.
 */
function NextBuy({ strategy, baskets, onPreview }: { strategy: Strategy; baskets: Basket[]; onPreview: () => void }) {
  const t = useT();
  const split = useNextSplit(strategy.id);
  const basket = activeBasketOf(strategy, baskets);
  const p = split.data;
  const { bought, equalBps } = nextBuyShape(p?.rows ?? []);
  const target = p ? onTargetText(p, t) : null;
  return (
    <section aria-label={t("strategies.overview.nextBuy")} className={CARD}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-[8rem] flex-1 flex-col gap-0.5">
          <Heading>{t("strategies.overview.nextBuy")}</Heading>
          {basket && <p className="truncate text-sm text-muted-foreground">{basket.name}</p>}
        </div>
        <Button variant="link" size="sm" className="h-auto shrink-0 p-0" onClick={onPreview}>
          {t("strategies.overview.previewNext")}
          <ArrowUpRightIcon data-icon="inline-end" />
        </Button>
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
                    <span className="font-medium text-foreground">{r.symbol ?? shortMiddle(r.token)}</span> {formatPct(r.nextShareBps / 100, { digits: 0 })}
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
      <ExpandableDetails summary={t("strategies.overview.basketDetails")} className="border-t pt-3">
        <div className="flex flex-col gap-4">
          <BasketMix strategy={strategy} baskets={baskets} limit={50} heading={false} summarizeEven={false} />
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
      <section aria-label={t("strategies.destination.title")} className={cn(CARD, "flex-row items-center gap-3")}>
        <IconTile icon={WalletIcon} tone="muted" />
        <div className="flex min-w-0 flex-col">
          <Heading>{t("strategies.destination.title")}</Heading>
          <p className="text-sm font-medium">{t("strategies.destination.hold")}</p>
        </div>
      </section>
    );
  const saved = book.data?.find((a) => a.address.toLowerCase() === dest.address.toLowerCase());
  return (
    <section aria-label={t("strategies.destination.title")} className={CARD}>
      <div className="flex items-center gap-3">
        <IconTile icon={WalletForwardIcon} tone="primary" />
        <div className="flex min-w-0 flex-col">
          <Heading>{t("strategies.destination.title")}</Heading>
          <p className="text-sm font-medium">{t("strategies.overview.deliveredElsewhere")}</p>
        </div>
      </div>
      <dl className="flex flex-col gap-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("strategies.preview.delivery.recipient")}</dt>
          <dd className="flex min-w-0 items-center gap-1.5 font-medium">
            {saved && <DestinationAvatar label={saved.label} icon={saved.icon} size="xs" />}
            <span className="truncate">{saved?.label ?? shortMiddle(dest.address, 6, 5)}</span>
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("strategies.overview.address")}</dt>
          <dd className="flex items-center gap-0.5 font-mono text-xs" title={dest.address}>
            {shortMiddle(dest.address, 6, 5)}
            <CopyButton value={dest.address} label={t("explorer.copyAddress")} />
          </dd>
        </div>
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
  const preview = useRef<HTMLElement>(null);
  const openedAtStart = useRef(previewOpen);
  // Opened from the "Preview next batch" menu item: bring the dry run into view.
  useEffect(() => {
    if (openedAtStart.current) preview.current?.scrollIntoView({ block: "start" });
  }, []);
  const assetCount = activeBasketOf(strategy, baskets)?.items.length ?? null;
  function openPreview() {
    onPreviewOpenChange(true);
    requestAnimationFrame(() => preview.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }
  return (
    <div className="flex flex-col gap-4">
      <SummaryCard strategy={strategy} baskets={baskets} assetCount={assetCount} />
      {/* Three columns once the window is wide: the next buy, what happened, then whether the basket is ready and where the
          bought assets go, stacked so the three columns end at about the same height. */}
      <div className="grid gap-4 md:grid-cols-2 md:items-start lg:grid-cols-3">
        <NextBuy strategy={strategy} baskets={baskets} onPreview={openPreview} />
        <section aria-label={t("strategies.cards.lastBuys")} className={CARD}>
          <LastBuys strategy={strategy} />
        </section>
        <div className="grid min-w-0 gap-4 md:col-span-2 md:grid-cols-2 md:items-start lg:col-span-1 lg:grid-cols-1">
          <section aria-label={t("strategies.readiness.title")} className={CARD}>
            <TokenReadiness strategy={strategy} />
          </section>
          <DeliveryCard strategy={strategy} />
        </div>
      </div>
      {previewOpen && (
        <section ref={preview} aria-label={t("strategies.overview.previewTitle")} className={cn(CARD, "scroll-mt-2")}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Heading>{t("strategies.overview.previewTitle")}</Heading>
            </div>
            <Button variant="ghost" size="icon-sm" onClick={() => onPreviewOpenChange(false)} aria-label={t("strategies.overview.previewHide")}>
              <XIcon />
            </Button>
          </div>
          {dirty && <p className="text-sm text-muted-foreground">{t("strategies.dialog.unsaved")}</p>}
          <StrategyPreview strategy={strategy} />
        </section>
      )}
    </div>
  );
}
