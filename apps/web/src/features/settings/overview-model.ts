import type { StatusInput } from "./settings-status";

/**
 * The one sentence over the Overview: do buys run now. `stopped`: none does (the emergency stop, a limit of $0); `locked`: live ones wait for the
 * vault; `idle`: there is no strategy to buy for; `unknown`: the answer that decides it did not come.
 */
export type Verdict = "loading" | "unknown" | "stopped" | "locked" | "idle" | "live" | "paper";

export function verdictOf({ settings, vault, overview }: Pick<StatusInput, "settings" | "vault" | "overview">): Verdict {
  if (settings.state !== "ok") return settings.state === "error" ? "unknown" : "loading";
  const { killSwitch, globalMaxTradeUsd, globalDailyCapUsd, tradingMode } = settings.data;
  if (killSwitch || globalMaxTradeUsd === 0 || globalDailyCapUsd === 0) return "stopped";
  if (vault.state === "loading" || overview.state === "loading") return "loading";
  const live = tradingMode === "live";
  // A simulated buy signs nothing, so only a live one depends on the vault.
  if (live && vault.state === "error") return "unknown";
  if (live && vault.state === "ok" && vault.data.initialized && !vault.data.unlocked) return "locked";
  if (overview.state === "error") return "unknown";
  if (overview.data.counts.activeStrategies === 0) return "idle";
  return tradingMode;
}

/** Every answer is in: only then may the page say that nothing needs you. */
export const allAnswered = (input: StatusInput): boolean => Object.values(input).every((f) => f.state === "ok");
