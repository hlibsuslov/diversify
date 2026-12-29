import { ClockIcon, InfoIcon, ArrowDownToLineIcon, CalendarClockIcon, WalletIcon, FuelIcon, type LucideIcon } from "lucide-react";
import type { Strategy } from "@diversify/shared";
import type { ReactNode } from "react";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAddressBook } from "@/hooks/use-address-book";
import { formatPct, formatUsd, shortMiddle, timeUntil } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { deliveryTargets } from "./lane-model";
import { potProgress } from "./overview-model";
import { nextBuyText } from "./strategy-card-parts";
import { pendingRetry, TryNow } from "./try-now";
import { idleLabel, potTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { TopUpLine } from "./top-up-line";
import { scheduleBrief, sourceWords } from "./strategy-words";

/** `more`: the other values of a rule that has several, as one short mark ("+1") with the full list on hover and for readers. */
function Rule({
  icon: Icon,
  label,
  value,
  detail,
  lead,
  more,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  detail?: string;
  lead?: ReactNode;
  more?: string[];
}) {
  return (
    <li className="grid min-w-0 content-start grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5">
      <Icon aria-hidden="true" className="row-span-2 mt-0.5 size-4 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
        {lead}
        <span className="line-clamp-2 wrap-anywhere" title={[[value, ...(more ?? [])].join(", "), detail].filter(Boolean).join(". ")}>
          {value}
          {more && more.length > 0 && <span className="sr-only">, {more.join(", ")}</span>}
          {detail && <span className="sr-only">. {detail}</span>}
        </span>
        {more && more.length > 0 && (
          <span aria-hidden="true" className="shrink-0 text-xs font-normal text-muted-foreground">
            +{more.length}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * The rules of a strategy as a quiet list of label and value: how much of which deposits it takes, when it buys, where the
 * bought assets go and the network fee. The icon and label identify the same rule across cards.
 */
export function StrategyRules({ strategy: s, className }: { strategy: Strategy; className?: string }) {
  const t = useT();
  const book = useAddressBook();
  const dest = s.destination;
  // A basket across chain families sends each family to its own address: every one is named, the first gives the mark.
  const sends = deliveryTargets(s).map(({ address }) => ({ address, entry: book.data?.find((a) => a.address.toLowerCase() === address.toLowerCase()) }));
  const saved = sends[0]?.entry;
  const named = (x: (typeof sends)[number] | undefined) => (x ? (x.entry?.label ?? shortMiddle(x.address, 6, 5)) : "");
  const feeLimit = formatPct(s.maxFeePct, { digits: Number.isInteger(s.maxFeePct) ? 0 : 1 });
  return (
    <ul aria-label={t("strategies.cards.rules")} className={cn("grid gap-x-4 gap-y-3 @sm:grid-cols-2", className)}>
      <Rule icon={ArrowDownToLineIcon} label={t("strategies.source.title")} value={sourceWords(s)} />
      <Rule icon={CalendarClockIcon} label={t("strategies.timing.label")} value={scheduleBrief(s.schedule)} />
      {dest.mode === "hold" ? (
        <Rule icon={WalletIcon} label={t("strategies.destination.title")} value={t("strategies.destination.hold")} />
      ) : (
        <Rule
          icon={WalletIcon}
          label={t("strategies.destination.title")}
          lead={saved && <DestinationAvatar label={saved.label} icon={saved.icon} size="xs" />}
          value={`${t("strategies.destination.sendTo")} ${named(sends[0])}`}
          more={sends.slice(1).map(named)}
          detail={t(`strategies.destination.delivery.summary.${dest.delivery}`)}
        />
      )}
      <Rule
        icon={FuelIcon}
        label={t("strategies.fee.label")}
        value={t("strategies.cards.feeValue", { level: t(`strategies.fee.${s.feeLevel}`), pct: feeLimit })}
      />
    </ul>
  );
}

/** The engine's own reason the pot waits, behind a small info button: it is technical and not translated. */
function WaitingReason({ reason }: { reason: string }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="relative z-10 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <InfoIcon className="size-3.5" aria-hidden="true" />
          {t("strategies.glance.whyWaiting")}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-left font-mono text-xs leading-snug break-words">{reason}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The pot: what it holds, and, when the strategy has an amount the pot must reach, a bar with what is still missing. Then when the
 * next buy happens. No bar and no percentage without a real target.
 */
export function PotGlance({ strategy: s, variant = "compact" }: { strategy: Strategy; variant?: "large" | "compact" | "dense" | "list" }) {
  const large = variant === "large";
  const narrow = variant === "dense";
  const t = useT();
  const pot = s.state.potUsd ?? 0;
  const target = potTarget(s);
  const progress = potProgress(pot, target);
  const next = s.enabled ? nextBuyText(s, t) : t(idleLabel(s));
  const retry = pendingRetry(s);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2",
        !large && "relative rounded-lg bg-muted/55 px-3.5 py-3 md:pb-4",
        narrow && "gap-1.5 px-3 py-2.5 md:pb-3.5",
        variant === "list" && "max-lg:gap-1.5 max-lg:bg-transparent max-lg:px-0 max-lg:pt-0 max-md:pb-0",
        !large && !narrow && "xl:pb-3 xl:min-h-[4.25rem] xl:grid xl:grid-cols-[auto_1fr] xl:items-center xl:gap-x-3",
      )}
    >
      {large && <Heading>{t("strategies.status.pot")}</Heading>}
      <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
        <span
          className={cn(
            "leading-none font-semibold tracking-tight",
            large ? "text-3xl" : "text-2xl",
            narrow && "text-xl",
            variant === "list" && "max-xl:text-xl",
          )}
        >
          {formatUsd(pot)}
        </span>
        {target !== null && <span className="text-sm text-muted-foreground">{t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>}
        {!large && <span className="text-xs text-muted-foreground">{t("home.brief.inPot")}</span>}
      </p>
      {progress && target !== null && (
        <Progress
          className={large ? undefined : "order-last col-span-full bg-foreground/10 md:absolute md:col-auto md:inset-x-3.5 md:bottom-1.5 md:w-auto md:h-0.5"}
          value={progress.pct}
          aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })}
        />
      )}
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground",
          !large && "text-xs",
          !large && !narrow && "xl:justify-end",
        )}
      >
        {next && (
          <span className="flex min-w-0 items-center gap-1.5">
            <ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="wrap-anywhere">{next}</span>
          </span>
        )}
        {progress && progress.remaining > 0 && <span className="tabular-nums">{t("strategies.glance.toGo", { amount: formatUsd(progress.remaining) })}</span>}
        {!large && s.enabled && s.state.waitingReason && <WaitingReason reason={serverText(s.state.waitingReason)} />}
      </div>
      {large && s.enabled && s.state.waitingReason && (
        <span className="self-start">
          <WaitingReason reason={serverText(s.state.waitingReason)} />
        </span>
      )}
      {large && retry && (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
          {t("strategies.retry.next", { when: timeUntil(retry) })}
          <TryNow strategy={s} />
        </p>
      )}
      {large && s.enabled && s.state.topUp && <TopUpLine topUp={s.state.topUp} />}
    </div>
  );
}
