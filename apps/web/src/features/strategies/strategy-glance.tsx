import type { ReactNode } from "react";
import { CalendarClockIcon, ClockIcon, InfoIcon, PiggyBankIcon, WalletIcon, ZapIcon } from "lucide-react";
import type { FeeLevel, Strategy } from "@diversify/shared";
import { Progress } from "@/components/ui/progress";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { WalletForwardIcon } from "@/components/common/financial-icons";
import { useAddressBook } from "@/hooks/use-address-book";
import { formatPct, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { potProgress } from "./overview-model";
import { nextBuyText } from "./strategy-card-parts";
import { idleLabel, potTarget } from "./strategy-state";
import { Heading } from "./strategy-ui";
import { scheduleBrief, sourceWords } from "./strategy-words";

const FEE_BARS: Record<FeeLevel, number> = { economy: 1, standard: 2, fast: 3 };
const BAR_HEIGHT = ["h-1.5", "h-2.5", "h-3.5"] as const;

/** The fee level as three rising bars, as many filled as the level is high. The word beside it carries the meaning. */
export function FeeGauge({ level, className }: { level: FeeLevel; className?: string }) {
  const filled = FEE_BARS[level];
  return (
    <span aria-hidden="true" className={cn("flex h-3.5 items-end justify-center gap-0.5", className)}>
      {BAR_HEIGHT.map((h, i) => (
        <span key={h} className={cn("w-1 rounded-[1px]", h, i < filled ? "bg-current" : "bg-current/25")} />
      ))}
    </span>
  );
}

const RING_R = 7;
const RING_C = 2 * Math.PI * RING_R;

/** A share of 100 as a small ring. */
export function ShareRing({ pct, className }: { pct: number; className?: string }) {
  const filled = (Math.min(100, Math.max(0, pct)) / 100) * RING_C;
  return (
    <svg aria-hidden="true" viewBox="0 0 18 18" className={cn("size-[1.125rem] -rotate-90", className)}>
      <circle cx="9" cy="9" r={RING_R} fill="none" strokeWidth="3" className="stroke-muted-foreground/20" />
      <circle cx="9" cy="9" r={RING_R} fill="none" strokeWidth="3" strokeDasharray={`${filled} ${RING_C}`} className="stroke-primary" />
    </svg>
  );
}

const SCHEDULE_ICON = { per_deposit: ZapIcon, interval: CalendarClockIcon, threshold: PiggyBankIcon } as const;

function Rule({ glyph, label, value, detail, mark }: { glyph: ReactNode; label: string; value: string; detail?: string; mark?: ReactNode }) {
  return (
    <li className="flex min-w-0 items-center gap-3">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground [&>svg]:size-4">
        {glyph}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="flex min-w-0 items-center gap-1.5">
          {mark}
          <span className="truncate text-sm font-medium" title={detail ? `${value}. ${detail}` : value}>
            {value}
            {detail && <span className="sr-only">. {detail}</span>}
          </span>
        </span>
      </span>
    </li>
  );
}

/**
 * The rules of a strategy as four small tiles, each a glyph and a few words: when it buys, how much of which deposits it takes,
 * the network fee level and where the bought assets go.
 */
export function StrategyRules({ strategy: s, className }: { strategy: Strategy; className?: string }) {
  const t = useT();
  const book = useAddressBook();
  const dest = s.destination;
  const saved = dest.mode === "forward" ? book.data?.find((a) => a.address.toLowerCase() === dest.address.toLowerCase()) : undefined;
  const ScheduleIcon = SCHEDULE_ICON[s.schedule.mode];
  const feeLimit = formatPct(s.maxFeePct, { digits: Number.isInteger(s.maxFeePct) ? 0 : 1 });
  return (
    <ul aria-label={t("strategies.timing.label")} className={cn("grid gap-3 @sm:grid-cols-2", className)}>
      <Rule glyph={<ScheduleIcon />} label={t("strategies.timing.label")} value={scheduleBrief(s.schedule)} />
      <Rule glyph={<ShareRing pct={s.percentBps / 100} />} label={t("strategies.source.title")} value={sourceWords(s)} />
      <Rule
        glyph={<FeeGauge level={s.feeLevel} />}
        label={t("strategies.fee.label")}
        value={t("strategies.cards.feeValue", { level: t(`strategies.fee.${s.feeLevel}`), pct: feeLimit })}
      />
      {dest.mode === "hold" ? (
        <Rule glyph={<WalletIcon />} label={t("strategies.destination.title")} value={t("strategies.destination.hold")} />
      ) : (
        <Rule
          glyph={<WalletForwardIcon />}
          label={t("strategies.destination.title")}
          value={`${t("strategies.destination.sendTo")} ${saved?.label ?? shortMiddle(dest.address, 6, 5)}`}
          mark={saved && <DestinationAvatar label={saved.label} icon={saved.icon} size="xs" />}
          detail={t(`strategies.destination.delivery.summary.${dest.delivery}`)}
        />
      )}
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
export function PotGlance({ strategy: s, large = false }: { strategy: Strategy; large?: boolean }) {
  const t = useT();
  const pot = s.state.potUsd ?? 0;
  const target = potTarget(s);
  const progress = potProgress(pot, target);
  const next = s.enabled ? nextBuyText(s, t) : t(idleLabel(s));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {large && <Heading>{t("strategies.status.pot")}</Heading>}
      <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
        <span className={cn("leading-none font-semibold tracking-tight", large ? "text-3xl" : "text-xl")}>{formatUsd(pot)}</span>
        {target !== null && <span className="text-sm text-muted-foreground">{t("strategies.status.ofTarget", { target: formatUsd(target) })}</span>}
        {!large && <span className="text-xs text-muted-foreground">{t("home.brief.inPot")}</span>}
      </p>
      {progress && target !== null && (
        <Progress value={progress.pct} aria-label={t("strategies.status.potProgress", { pot: formatUsd(pot), target: formatUsd(target) })} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground">
        {next && (
          <span className="flex min-w-0 items-center gap-1.5">
            <ClockIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{next}</span>
          </span>
        )}
        {progress && progress.remaining > 0 && <span className="tabular-nums">{t("strategies.glance.toGo", { amount: formatUsd(progress.remaining) })}</span>}
      </div>
      {s.enabled && s.state.waitingReason && (
        <span className="self-start">
          <WaitingReason reason={s.state.waitingReason} />
        </span>
      )}
    </div>
  );
}
