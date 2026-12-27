import type { Settings } from "@diversify/shared";
import type { StreamStatus } from "@/hooks/use-live-stream";
import type { MessageKey } from "@/lib/i18n";

export const KIND_LABEL = { evm: "account.evm", solana: "account.solana", local: "account.local" } as const satisfies Record<string, MessageKey>;

/** How things stand, in the one word that opens the account menu. Settings not loaded yet are unknown, never paper. */
export type AccountState = "stopped" | "lost" | "live" | "paper" | "unknown";

/** A stop outranks all; without a connection the mode is only what was last heard. */
export function accountState(settings: Pick<Settings, "killSwitch" | "tradingMode"> | undefined, lost: boolean): AccountState {
  if (settings?.killSwitch) return "stopped";
  if (lost) return "lost";
  return settings?.tradingMode ?? "unknown";
}

/** The word in the bar. */
export const ACCOUNT_STATE_WORD: Record<AccountState, MessageKey> = {
  stopped: "account.stoppedTag",
  lost: "account.liveOff",
  live: "mode.liveTag",
  paper: "mode.paperTag",
  unknown: "settings.nav.account",
};

/** The same said in full, for its name. */
export const ACCOUNT_STATE_LABEL: Record<AccountState, MessageKey> = {
  stopped: "account.state.stopped",
  lost: "account.state.lost",
  live: "account.state.live",
  paper: "account.state.paper",
  unknown: "account.state.unknown",
};

export const STREAM_LABEL: Record<StreamStatus, MessageKey> = {
  open: "account.liveOn",
  connecting: "account.liveConnecting",
  closed: "account.liveOff",
};
