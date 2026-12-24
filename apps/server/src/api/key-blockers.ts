import type { WhoamiBlocker } from "@diversify/shared";

interface State {
  vault: { initialized: boolean; unlocked: boolean };
  killSwitch: boolean;
  tradingMode: "paper" | "live";
  /** Whether this server may trade with real money at all. */
  liveAllowed: boolean;
  /** What is left of each daily limit that counts for this caller: the shared ones and its own. */
  buyLeftUsd: (number | null | undefined)[];
  sendLeftUsd: (number | null | undefined)[];
}

const used = (left: State["buyLeftUsd"]) => left.some((usd) => typeof usd === "number" && usd <= 0);

/** What stands in the way of a caller that may trade. Each of them is the owner's to change; the routes refuse by themselves. */
export function blockersFor(s: State): WhoamiBlocker[] {
  const found: WhoamiBlocker[] = [];
  if (!s.vault.initialized)
    found.push({
      code: "vault_not_set_up",
      message: "There is no vault yet, so no wallet to buy with.",
      nextAction: "The owner sets the master password in the panel.",
    });
  else if (!s.vault.unlocked)
    found.push({
      code: "vault_locked",
      message: "The vault is locked: no wallet can be made and no real transaction signed.",
      nextAction: "The owner unlocks it in the panel.",
    });
  if (s.killSwitch)
    found.push({ code: "kill_switch", message: "The emergency stop is on: no buy starts.", nextAction: "The owner turns it off in the panel or Telegram." });
  if (s.tradingMode === "live" && !s.liveAllowed)
    found.push({
      code: "live_off_on_server",
      message: "Real trading is chosen, but this server doesn't allow it.",
      nextAction: "The owner starts the server with DIVERSIFY_ALLOW_LIVE=true, or goes back to test trading.",
    });
  const later = "Wait until older ones are 24 hours past, or the owner raises the limit in the panel.";
  if (used(s.buyLeftUsd)) found.push({ code: "buy_limit_used", message: "The daily limit for buying is used up.", nextAction: later });
  if (used(s.sendLeftUsd)) found.push({ code: "send_limit_used", message: "The daily limit for sends is used up.", nextAction: later });
  return found;
}
