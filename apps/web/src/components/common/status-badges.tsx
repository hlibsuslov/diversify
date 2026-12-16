import { BugIcon, CircleXIcon, InfoIcon, TriangleAlertIcon, type LucideIcon } from "lucide-react";
import type { ExecutionStatus, TokenRisk } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { tNow, useT, type MessageKey } from "@/lib/i18n";
import type { DepositStatus, EventLevel, ExecutionKind } from "@/lib/types";

type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const EXECUTION_TONE: Record<ExecutionStatus, Tone> = {
  held: "warning",
  pending: "neutral",
  quoted: "neutral",
  simulated: "info",
  signed: "info",
  submitted: "info",
  confirmed: "success",
  failed: "danger",
  skipped: "neutral",
  cancelled: "neutral",
};

export const EXECUTION_STATUSES = Object.keys(EXECUTION_TONE) as ExecutionStatus[];

/** Display text for an execution status; also used for filters and exports outside the badge. */
export const executionStatusLabel = (status: ExecutionStatus) => tNow(`status.execution.${status}`);

export function ExecutionStatusBadge({ status }: { status: ExecutionStatus }) {
  const t = useT();
  return <Badge variant={EXECUTION_TONE[status]}>{t(`status.execution.${status}`)}</Badge>;
}

const DEPOSIT_TONE: Record<DepositStatus, Tone> = { pending: "info", confirmed: "success", ignored: "neutral" };
export function DepositStatusBadge({ status }: { status: DepositStatus }) {
  const t = useT();
  return <Badge variant={DEPOSIT_TONE[status]}>{t(`status.deposit.${status}`)}</Badge>;
}

type RiskFlag = TokenRisk["flags"][number];

/** Plain-words label per analyser flag. Unknown codes fall back to the analyser's own message. */
const NOTE_LABEL: Record<string, MessageKey> = {
  freeze_authority: "status.note.freezeAuthority",
  mint_authority: "status.note.mintAuthority",
  permanent_delegate: "status.note.permanentDelegate",
  transfer_hook: "status.note.transferHook",
  transfer_fee: "status.note.transferFee",
  default_frozen: "status.note.defaultFrozen",
  non_transferable: "status.note.nonTransferable",
  proxy: "status.note.proxy",
  owner: "status.note.owner",
  holder_concentration: "status.note.holderConcentration",
  flagged_suspicious: "status.note.flaggedSuspicious",
  "no-sell-route": "status.note.noSellRoute",
  no_sell_route: "status.note.noSellRoute",
  route_check_skipped: "status.note.routeCheckSkipped",
  honeypot: "status.note.honeypot",
  "no-code": "status.note.notAToken",
  "not-erc20": "status.note.notAToken",
  not_a_mint: "status.note.notAToken",
  "unusual-decimals": "status.note.unusualDecimals",
  new_pair: "status.note.newPair",
  low_volume: "status.note.lowVolume",
  no_market_data: "status.note.noMarketData",
  analysis_failed: "status.note.analysisFailed",
};
/** Thin liquidity has its own amber warning next to the numbers, so the notes leave these two out. */
const LIQUIDITY_FLAGS = new Set(["very_low_liquidity", "low_liquidity"]);

/** What the automated check found about how a contract works. Information for the owner, never a verdict. */
export function contractNotes(risk: TokenRisk | null | undefined): RiskFlag[] {
  return risk ? risk.flags.filter((f) => !LIQUIDITY_FLAGS.has(f.code)) : [];
}

export function useNoteLabel(): (flag: RiskFlag) => string {
  const t = useT();
  return (flag) => {
    const key = NOTE_LABEL[flag.code];
    return key ? t(key) : flag.message;
  };
}

/** Neutral summary of a token's contract notes: the single note in words, or how many there are. */
export function RiskBadge({ risk }: { risk: TokenRisk | null | undefined }) {
  const t = useT();
  const label = useNoteLabel();
  if (!risk) return <Badge variant="neutral">{t("status.risk.unchecked")}</Badge>;
  const notes = contractNotes(risk);
  if (notes.length === 0) return <Badge variant="neutral">{t("status.risk.none")}</Badge>;
  const labels = notes.map(label);
  return (
    <Badge variant="info" className="max-w-44" title={labels.join(" · ")}>
      <span className="truncate">{labels.length === 1 ? labels[0] : t.plural("status.risk.flags", labels.length)}</span>
    </Badge>
  );
}

const LEVEL_TONE: Record<EventLevel, Tone> = { debug: "neutral", info: "info", warn: "warning", error: "danger" };
const LEVEL_ICON: Record<EventLevel, LucideIcon> = { debug: BugIcon, info: InfoIcon, warn: TriangleAlertIcon, error: CircleXIcon };
/** A log level as the log writes it (INFO, WARN), with a shape per level so it reads without colour; one width for all, so rows line up. */
export function EventLevelBadge({ level }: { level: EventLevel }) {
  const Icon = LEVEL_ICON[level];
  return (
    <Badge variant={LEVEL_TONE[level]} className="w-17 justify-start font-mono uppercase">
      <Icon aria-hidden="true" />
      {level}
    </Badge>
  );
}

export const EXECUTION_KINDS: ExecutionKind[] = ["auto_buy", "manual_buy", "forward", "withdraw", "gas_topup", "close_accounts"];
export const executionKindLabel = (k: ExecutionKind) => tNow(`status.kind.${k}`);

export function ModeTag({ mode }: { mode: "paper" | "live" }) {
  const t = useT();
  return mode === "live" ? <Badge variant="danger">{t("mode.liveTag")}</Badge> : <Badge variant="neutral">{t("mode.paperTag")}</Badge>;
}
