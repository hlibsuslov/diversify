import { TokenReadiness } from "./token-readiness";
import { useEffect, useRef } from "react";
import { ClockIcon, EyeIcon, EyeOffIcon, SendIcon, WalletIcon } from "lucide-react";
import type { Basket, Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { CopyButton } from "@/components/common/copy-button";
import { Hint } from "@/components/common/hint";
import { TokenAmount } from "@/components/common/token-amount";
import { useAddressBook } from "@/hooks/use-address-book";
import { formatDateTime, formatUsd, shortMiddle, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketHistory } from "./basket-history";
import { BasketMix } from "./basket-mix";
import { NextBuyLine } from "./holdings-table";
import { LastBuys } from "./last-buys";
import { StrategyPreview } from "./strategy-preview";
import { potTarget } from "./strategy-state";
import { Heading, IconTile } from "./strategy-ui";
import { scheduleWords } from "./strategy-words";

const CARD = "flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-5";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** Where the money is now: the pot, how close it is to the next buy, and why it may be waiting. */
function PotCard({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const { state } = strategy;
  const target = potTarget(strategy);
  const pot = state.potUsd ?? 0;
  const empty = state.pot.length === 0 || pot === 0;
  const nextBuy = !strategy.enabled
    ? t("home.brief.paused")
    : state.nextRunAt
      ? `${timeUntil(state.nextRunAt)} · ${formatDateTime(state.nextRunAt)}`
      : scheduleWords(strategy.schedule);
  return (
    <section aria-label={t("strategies.status.pot")} className={cn(CARD, "gap-5")}>
      <div className="flex flex-col gap-2">
        <Heading>
          <Hint term="pot">{t("strategies.status.pot")}</Hint>
        </Heading>
        <p className="flex flex-wrap items-baseline gap-x-3 text-4xl leading-none font-semibold tracking-tight tabular-nums">
          {formatUsd(pot)}
          {target !== null && (
            <span className="text-sm font-normal tracking-normal text-muted-foreground">{t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>
          )}
        </p>
      </div>
      {target !== null && (
        <Progress
          className="h-2"
          value={Math.min(100, (pot / Math.max(target, 0.01)) * 100)}
          aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
        />
      )}
      {state.waitingReason ? (
        <p className="flex items-start gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          <ClockIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            <span className="font-medium">{t("strategies.status.waiting")}</span> {state.waitingReason}
          </span>
        </p>
      ) : (
        empty && <p className="text-sm text-muted-foreground">{t("strategies.status.empty")}</p>
      )}
      {state.pot.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          {state.pot.map((p) => (
            <li key={p.asset}>
              <TokenAmount chain={strategy.chain} asset={p.asset} amount={p.amount} />
            </li>
          ))}
        </ul>
      )}
      <dl className={cn("grid grid-cols-1 gap-x-6 gap-y-3 border-t pt-4", state.nextBasketAt ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        <Fact label={t("strategies.status.nextBatch")}>{nextBuy}</Fact>
        <Fact label={t("strategies.status.lastBatch")}>{state.lastBatchAt ? formatDateTime(state.lastBatchAt) : t("strategies.status.noneYet")}</Fact>
        {state.nextBasketAt && <Fact label={t("strategies.status.nextSwitch")}>{formatDateTime(state.nextBasketAt)}</Fact>}
      </dl>
    </section>
  );
}

/** Where the bought tokens end up: this wallet, or a saved address. */
function DestinationCard({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const book = useAddressBook();
  const dest = strategy.destination;
  const saved = dest.mode === "forward" ? book.data?.find((a) => a.address.toLowerCase() === dest.address.toLowerCase()) : undefined;
  return (
    <section aria-label={t("strategies.destination.title")} className={CARD}>
      <Heading>{t("strategies.destination.title")}</Heading>
      <div className="flex min-w-0 items-center gap-3">
        <IconTile icon={dest.mode === "hold" ? WalletIcon : SendIcon} tone="muted" />
        {dest.mode === "hold" ? (
          <p className="text-sm font-medium">{t("strategies.destination.hold")}</p>
        ) : (
          <div className="flex min-w-0 flex-col gap-0.5 text-sm">
            <p className="truncate">
              {t("strategies.destination.sendTo")} <span className="font-medium">{saved?.label ?? shortMiddle(dest.address, 6, 5)}</span>
            </p>
            {saved && (
              <p className="flex items-center gap-0.5 self-start font-mono text-xs text-muted-foreground">
                {shortMiddle(dest.address, 6, 5)}
                <CopyButton value={dest.address} label={t("explorer.copyAddress")} />
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t(`strategies.destination.delivery.summary.${dest.delivery}`)}</p>
          </div>
        )}
      </div>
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

/** The strategy at a glance: the pot, what it buys, the latest buys, where they go, and a dry run on request. */
export function StrategyOverview({ strategy, baskets, previewOpen, onPreviewOpenChange, dirty }: Props) {
  const t = useT();
  const preview = useRef<HTMLElement>(null);
  const openedAtStart = useRef(previewOpen);
  // Opened from the "Preview next batch" menu item: bring the dry run into view.
  useEffect(() => {
    if (openedAtStart.current) preview.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <div className="flex flex-col gap-4">
      <PotCard strategy={strategy} />
      <div className="grid gap-4 md:grid-cols-2 md:items-start">
        <section aria-label={t("strategies.cards.buys")} className={CARD}>
          <BasketMix strategy={strategy} baskets={baskets} limit={8} />
          <NextBuyLine strategy={strategy} />
          <BasketHistory strategy={strategy} />
        </section>
        <div className="flex min-w-0 flex-col gap-4">
          <section aria-label={t("strategies.cards.lastBuys")} className={CARD}>
            <LastBuys strategy={strategy} />
          </section>
          <DestinationCard strategy={strategy} />
        </div>
      </div>
      <section aria-label={t("strategies.readiness.title")} className={CARD}>
        <TokenReadiness strategy={strategy} />
      </section>
      <section ref={preview} aria-label={t("strategies.overview.previewTitle")} className={cn(CARD, "scroll-mt-2")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Heading>{t("strategies.overview.previewTitle")}</Heading>
            {!previewOpen && <p className="text-sm text-muted-foreground">{t("strategies.overview.previewHint")}</p>}
          </div>
          <Button variant="outline" onClick={() => onPreviewOpenChange(!previewOpen)} aria-expanded={previewOpen}>
            {previewOpen ? <EyeOffIcon data-icon="inline-start" /> : <EyeIcon data-icon="inline-start" />}
            {previewOpen ? t("strategies.overview.previewHide") : t("strategies.card.preview")}
          </Button>
        </div>
        {previewOpen && (
          <>
            {dirty && <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">{t("strategies.dialog.unsaved")}</p>}
            <StrategyPreview strategy={strategy} />
          </>
        )}
      </section>
    </div>
  );
}
