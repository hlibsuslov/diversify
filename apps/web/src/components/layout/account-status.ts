import type { Settings } from "@diversify/shared";
import type { StreamStatus } from "@/hooks/use-live-stream";
import type { MessageKey } from "@/lib/i18n";

export const KIND_LABEL = { evm: "account.evm", solana: "account.solana", local: "account.local" } as const satisfies Record<string, MessageKey>;

/** What the dot on the account button says. A stop outranks the mode; settings not loaded yet are unknown, never paper. */
export type AccountState = "stopped" | "live" | "paper" | "unknown";

export function accountState(settings: Pick<Settings, "killSwitch" | "tradingMode"> | undefined): AccountState {
  if (!settings) return "unknown";
  if (settings.killSwitch) return "stopped";
  return settings.tradingMode === "live" ? "live" : "paper";
}

export const ACCOUNT_STATE_LABEL: Record<AccountState, MessageKey> = {
  stopped: "account.state.stopped",
  live: "account.state.live",
  paper: "account.state.paper",
  unknown: "account.state.unknown",
};

/** Dot colour per state; unknown has none, so it can't pass for a good state. */
export const ACCOUNT_STATE_DOT: Record<AccountState, string | null> = {
  stopped: "bg-danger",
  live: "bg-warning",
  paper: "bg-muted-foreground/50",
  unknown: null,
};

export const STREAM_LABEL: Record<StreamStatus, MessageKey> = {
  open: "account.liveOn",
  connecting: "account.liveConnecting",
  closed: "account.liveOff",
};

export const STREAM_DOT: Record<StreamStatus, string> = {
  open: "bg-success",
  connecting: "animate-pulse bg-warning",
  closed: "bg-danger",
};
