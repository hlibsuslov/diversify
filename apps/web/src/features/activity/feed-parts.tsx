import type { ComponentType, ReactNode, SVGProps } from "react";
import { BanIcon, CircleCheckIcon, CircleXIcon, ClockIcon, PauseIcon, TriangleAlertIcon, WalletIcon } from "lucide-react";
import { formatUnits, type BatchHealth, type ChainKey, type ExecutionStatus } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { ChainIcon } from "@/components/common/chain-icon";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { TokenIcon } from "@/components/common/token-icon";
import { useAssetMetaState } from "@/hooks/use-tokens";
import { shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { DepositStatus } from "@/lib/types";
import type { Party } from "./activity-model";

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** The chain's logo in the corner of a 40 px mark, so a row never needs a separate network column. */
function ChainCorner({ chain }: { chain: ChainKey }) {
  return (
    <span className="absolute -right-0.5 -bottom-0.5 flex rounded-full bg-background p-px">
      <ChainIcon chain={chain} size={14} />
    </span>
  );
}

/** A type mark: a glyph on a quiet tile (deposit, send, gas top-up, reclaim). */
export function GlyphMark({ icon: Glyph, chain, small = false }: { icon: Icon; chain?: ChainKey; small?: boolean }) {
  return (
    <span className={cn("relative flex shrink-0", small ? "size-8" : "size-10")} aria-hidden="true">
      <span className="flex size-full items-center justify-center rounded-full bg-muted text-foreground/70">
        <Glyph className={small ? "size-4" : "size-[18px]"} />
      </span>
      {chain && <ChainCorner chain={chain} />}
    </span>
  );
}

/** One token's icon as the row's mark (a single buy). */
export function TokenMark({ chain, asset, small = false }: { chain: ChainKey; asset: string; small?: boolean }) {
  const symbol = useSymbol(chain, asset);
  return (
    <span className={cn("relative flex shrink-0", small ? "size-8" : "size-10")} aria-hidden="true">
      <TokenIcon chain={chain} asset={asset} symbol={symbol} size={small ? "lg" : "xl"} />
      {!small && <ChainCorner chain={chain} />}
    </span>
  );
}

/** Two of a batch's tokens, one over the other's corner; the count is in the row's sentence. */
export function TokenPairMark({ chain, tokens, fallback }: { chain: ChainKey; tokens: string[]; fallback: Icon }) {
  const [first, second] = tokens;
  const firstSymbol = useSymbol(chain, first ?? null);
  const secondSymbol = useSymbol(chain, second ?? null);
  if (!first) return <GlyphMark icon={fallback} chain={chain} />;
  if (!second) return <TokenMark chain={chain} asset={first} />;
  return (
    <span className="relative flex size-10 shrink-0" aria-hidden="true">
      <TokenIcon chain={chain} asset={first} symbol={firstSymbol} size="lg" className="absolute top-0 left-0" />
      <TokenIcon chain={chain} asset={second} symbol={secondSymbol} size="md" className="absolute right-0 bottom-0 rounded-full ring-2 ring-background" />
    </span>
  );
}

/** Who is on the other side: a saved destination's own mark, a wallet tile, or a plain tile for an address nobody named. */
export function PartyMark({ party, chain, fallback, size = "lg" }: { party: Party | null; chain?: ChainKey; fallback: Icon; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-10" : "size-8";
  if (party?.kind === "destination")
    return (
      <span className={cn("relative flex shrink-0", box)} aria-hidden="true">
        <DestinationAvatar label={party.label} icon={party.icon} size={size} />
        {chain && <ChainCorner chain={chain} />}
      </span>
    );
  const Glyph = party?.kind === "wallet" ? WalletIcon : fallback;
  return (
    <span className={cn("relative flex shrink-0", box)} aria-hidden="true">
      <span className="flex size-full items-center justify-center rounded-[28%] bg-muted text-foreground/70">
        <Glyph className={size === "lg" ? "size-[18px]" : "size-4"} />
      </span>
      {chain && <ChainCorner chain={chain} />}
    </span>
  );
}

/** A party's name, or its address in short form when nobody named it. */
export function PartyName({ party, className }: { party: Party; className?: string }) {
  if (party.kind !== "unknown") return <span className={cn("truncate", className)}>{party.label}</span>;
  return (
    <span className={cn("truncate font-mono text-[0.95em]", className)} title={party.address}>
      {shortMiddle(party.address, 6, 4)}
    </span>
  );
}

/** Plain text for a party inside a translated sentence. */
export const partyText = (party: Party) => (party.kind === "unknown" ? shortMiddle(party.address, 6, 4) : party.label);

// ---------------------------------------------------------------- status

type Tone = "success" | "info" | "warning" | "danger" | "neutral";
export interface StatusLook {
  tone: Tone;
  icon: Icon;
  label: MessageKey;
}

const EXECUTION_LOOK: Partial<Record<ExecutionStatus, StatusLook>> = {
  held: { tone: "warning", icon: PauseIcon, label: "status.execution.held" },
  pending: { tone: "info", icon: ClockIcon, label: "status.execution.pending" },
  quoted: { tone: "info", icon: ClockIcon, label: "status.execution.quoted" },
  simulated: { tone: "info", icon: ClockIcon, label: "status.execution.simulated" },
  signed: { tone: "info", icon: ClockIcon, label: "status.execution.signed" },
  submitted: { tone: "info", icon: ClockIcon, label: "status.execution.submitted" },
  failed: { tone: "danger", icon: CircleXIcon, label: "status.execution.failed" },
  skipped: { tone: "neutral", icon: BanIcon, label: "status.execution.skipped" },
  cancelled: { tone: "neutral", icon: BanIcon, label: "status.execution.cancelled" },
};
const DEPOSIT_LOOK: Partial<Record<DepositStatus | "too_old", StatusLook>> = {
  too_old: { tone: "warning", icon: TriangleAlertIcon, label: "status.deposit.tooOld" },
  pending: { tone: "info", icon: ClockIcon, label: "status.deposit.pending" },
  ignored: { tone: "neutral", icon: BanIcon, label: "status.deposit.ignored" },
};
const HEALTH_LOOK: Partial<Record<BatchHealth, StatusLook>> = {
  in_progress: { tone: "info", icon: ClockIcon, label: "activity.trace.health.in_progress" },
  partial: { tone: "warning", icon: TriangleAlertIcon, label: "activity.trace.health.partial" },
  failed: { tone: "danger", icon: CircleXIcon, label: "activity.trace.health.failed" },
  stopped: { tone: "neutral", icon: PauseIcon, label: "activity.trace.health.stopped" },
};

/** The details panel names a finished entry too; a row does not, since done is what most rows are. */
const DONE: Record<"execution" | "deposit" | "batch", StatusLook> = {
  execution: { tone: "success", icon: CircleCheckIcon, label: "status.execution.confirmed" },
  deposit: { tone: "success", icon: CircleCheckIcon, label: "status.deposit.confirmed" },
  batch: { tone: "success", icon: CircleCheckIcon, label: "activity.trace.health.completed" },
};

/** Done needs no word in a row: only what is not finished, or did not work, gets a tag. With `done`, a finished one gets one too. */
export const executionLook = (status: ExecutionStatus, done = false) => EXECUTION_LOOK[status] ?? (done && status === "confirmed" ? DONE.execution : null);
export const depositLook = (status: DepositStatus | "too_old", done = false) => DEPOSIT_LOOK[status] ?? (done && status === "confirmed" ? DONE.deposit : null);
export const healthLook = (health: BatchHealth, done = false) => HEALTH_LOOK[health] ?? (done && health === "completed" ? DONE.batch : null);

/**
 * A status as an icon and a word, so it reads without its colour. `compact` keeps only the icon on a phone (the word stays for
 * screen readers and as the tooltip), so the row's sentence keeps its room.
 */
export function StatusTag({ look, compact = false }: { look: StatusLook | null; compact?: boolean }) {
  const t = useT();
  if (!look) return null;
  const Glyph = look.icon;
  const label = t(look.label);
  return (
    <Badge variant={look.tone} className={cn("shrink-0", compact && "max-sm:size-5 max-sm:px-0")} title={compact ? label : undefined}>
      <Glyph aria-hidden="true" />
      <span className={cn(compact && "max-sm:sr-only")}>{label}</span>
    </Badge>
  );
}

// ---------------------------------------------------------------- amounts

/** "+0.213832 ETH" / "−0.04 LINK": a token amount with the direction it moved. Base units in, the token's decimals applied. */
export function SignedAmount({
  chain,
  asset,
  amount,
  sign,
  short = false,
  className,
}: {
  chain: ChainKey;
  asset: string | null;
  amount: string | null;
  sign: "+" | "-" | null;
  /** In a list: four decimals once the amount is a whole unit or more ("14.8207 LINK"), six below it ("0.004138 ETH"). */
  short?: boolean;
  className?: string;
}) {
  const { meta, pending } = useAssetMetaState(chain, asset);
  if (!asset || !amount) return <span className={cn("text-muted-foreground", className)}>—</span>;
  if (!meta) return pending ? <span aria-hidden="true" className="inline-block h-3.5 w-16 animate-pulse rounded-md bg-muted align-middle" /> : null;
  const fraction = short && BigInt(amount) >= 10n ** BigInt(meta.decimals) ? 4 : 6;
  return (
    <span className={cn("tabular-nums", className)}>
      {sign === "+" ? "+" : sign === "-" ? "\u2212" : ""}
      {formatUnits(amount, meta.decimals, fraction)} {meta.symbol}
    </span>
  );
}

/** One symbol, for sentences such as "Bought LINK". */
export function useSymbol(chain: ChainKey, asset: string | null): string | null {
  return useAssetMetaState(chain, asset).meta?.symbol ?? null;
}

/** Leading mark, two lines of words, two lines of figures and a reserved action column: every feed line has this shape. */
export function FeedLine({
  mark,
  title,
  status,
  sub,
  amount,
  meta,
  className,
}: {
  mark: ReactNode;
  title: ReactNode;
  status?: ReactNode;
  sub: ReactNode;
  amount: ReactNode;
  meta: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("flex min-w-0 flex-1 items-center gap-3", className)}>
      {mark}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          {/* A phone lets the sentence take a second line rather than cut off who the money went to. */}
          <span className="text-sm font-medium break-words max-sm:line-clamp-2 sm:truncate">{title}</span>
          {status}
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">{sub}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
        <span className="text-sm font-medium tabular-nums">{amount}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{meta}</span>
      </span>
    </span>
  );
}
