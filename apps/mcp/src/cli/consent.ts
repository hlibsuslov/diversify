import { CLOSE_CONFIRMATION, REPAIR_CONFIRMATION } from "@diversify/shared";
import type { Command } from "./owner-commands.ts";
import type { Question } from "./perform.ts";

/**
 * none: runs at once. confirm: a "yes" in the terminal, or --yes. spend: the same, asked as what it is, with the trading mode: it moves
 * or frees money, or lets the engine do it (docs/design/cli.md, decision 1).
 * This guards against accidents. What a key may do is decided by the server: an agent with a shell can call the API directly.
 */
export type Consent = "none" | "confirm" | "spend";

type Args = Record<string, unknown>;
type Rule = Consent | { levels: readonly Consent[]; of: (args: Args) => Consent };

/**
 * Every tool that is not read-only, by name (a test fails for one that is missing). Stopping never asks: emergency_stop and
 * switching a strategy off are always "none".
 */
const RULES: Record<string, Rule> = {
  emergency_stop: "none",
  set_strategy_enabled: { levels: ["none", "confirm"], of: (a) => (a.enabled === false ? "none" : "confirm") },
  replan_strategy: { levels: ["none", "confirm"], of: (a) => (a.dryRun === false ? "confirm" : "none") },
  // Asks or measures; nothing the engine does changes.
  ask_owner: "none",
  request_wallet_transfer: "none",
  refresh_token_analysis: "none",
  start_coverage_benchmark: "none",
  prepare_run: "none",
  // Adds something that buys nothing by itself: a new strategy is created switched off.
  create_basket: "none",
  create_strategy: "none",
  import_token: "none",
  set_token_favorite: "none",
  derive_wallet: "none",
  // Test money, but it sets the enabled strategies of a wallet in motion.
  simulate_deposit: "confirm",
  update_basket: "confirm",
  delete_basket: "confirm",
  update_strategy: "confirm",
  delete_strategy: "confirm",
  close_strategy: "confirm",
  archive_strategy: "confirm",
  update_settings: "confirm",
  // Retrying or releasing a buy spends; cancelling one gives its money back to the pot.
  manage_execution: { levels: ["confirm", "spend"], of: (a) => (a.action === "cancel" ? "confirm" : "spend") },
  run_strategy_now: "spend",
  fund_strategy: "spend",
  confirm_run: "spend",
  execute_run: "spend",
  send_assets: "spend",
  execute_convert: "spend",
};

type Known = Pick<Command, "name" | "annotations" | "owner">;

/** The table's rule; a write it does not know yet asks. */
function ruleFor(tool: Known): Rule {
  if (tool.owner) {
    const { consent, levels } = tool.owner;
    return typeof consent === "string" ? consent : { levels, of: consent };
  }
  if (Object.hasOwn(RULES, tool.name)) return RULES[tool.name]!;
  return tool.annotations.readOnlyHint ? "none" : "confirm";
}

export const hasExplicitConsent = (toolName: string): boolean => Object.hasOwn(RULES, toolName);

export function consentFor(tool: Known, args: Args): Consent {
  const rule = ruleFor(tool);
  return typeof rule === "string" ? rule : rule.of(args);
}

/** The levels a command can need, for `commands --json`: which one applies depends on the arguments. */
export function consentLevels(tool: Known): readonly Consent[] {
  const rule = ruleFor(tool);
  return typeof rule === "string" ? [rule] : rule.levels;
}

/** The words some changes ask for instead of a yes, and the argument they go in: typing them is the consent, a --yes is not enough. */
export function phraseFor(tool: Known, args: Args): { field: string; words: string } | null {
  if (tool.name === "close_strategy") return { field: "confirm", words: CLOSE_CONFIRMATION };
  if (tool.name === "repair_books") return { field: "confirm", words: REPAIR_CONFIRMATION };
  const words = tool.owner?.phrase?.(args);
  return words ? { field: "confirmPhrase", words } : null;
}

/** How a line about real money begins: it stands out. */
export const REAL = "REAL MONEY";

/** What a change means for money, and what it can't bring back. Always in sight while it is asked. */
export function gravity(q: Question): string[] {
  const money =
    q.level !== "spend"
      ? []
      : q.command.name === "set_trading_mode"
        ? [`${REAL}: from now on the engine buys with it.`]
        : q.who === null
          ? ["This moves money, or lets it move."]
          : q.who.tradingMode === "live"
            ? [`${REAL}: live trading is on.`]
            : ["Test mode: simulated, nothing real is sent."];
  return [...(q.command.owner?.warning ? [q.command.owner.warning] : []), ...money];
}

/** What can't be undone, or moves money, starts at "No": one Enter too many must not do it. */
export const grave = (q: Question): boolean =>
  q.level === "spend" || q.write?.method === "DELETE" || /^(delete|remove|revoke|disconnect|close|cancel|restore|end)_/.test(q.command.name);
