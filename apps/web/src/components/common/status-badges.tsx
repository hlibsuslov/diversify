import type { ExecutionStatus, TokenRisk } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";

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

export function ExecutionStatusBadge({ status }: { status: ExecutionStatus }) {
  const t = useT();
  return <Badge variant={EXECUTION_TONE[status]}>{t(`status.execution.${status}`)}</Badge>;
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
    return key ? t(key) : serverText(flag.message);
  };
}

export function ModeTag({ mode }: { mode: "paper" | "live" }) {
  const t = useT();
  return mode === "live" ? <Badge variant="danger">{t("mode.liveTag")}</Badge> : <span className="text-xs text-muted-foreground">{t("mode.paperTag")}</span>;
}
