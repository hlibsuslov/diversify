import { z } from "zod";
import { CHAINS, ReplanResult, StrategyPlanState, type StrategyPlanState as PlanStateT } from "@diversify/shared";
import { untrusted, usd } from "./format.ts";
import { CHANGES, READ_ONLY, defineTool, idField, type Tool } from "./toolkit.ts";

/**
 * A strategy's money and plans as data, and replanning it after a change: an agent reads codes (blockingReasons, nextAction),
 * never long prose, to tell whether money is free, kept for a token, in unsigned buys or settling on chain.
 */

export function planStateText(p: PlanStateT): string {
  const funds = p.funds.map(
    (f) =>
      `- ${f.symbol ? untrusted(f.symbol, 16) : f.asset}: total ${f.total}, available ${f.available} (of it from stale plans ${f.staleReserved}), reserved ${f.reserved}, in unsigned buys ${f.unsignedBuys}, settling ${f.pendingSettlement} (base units)`,
  );
  return [
    `Configuration v${p.configurationVersion} (${p.configFingerprint}), ${p.lifecycle}, ${p.enabled ? "enabled" : "disabled"}; checked ${p.checkedAt}.`,
    `USD: total ${usd(p.totalUsd)}, available ${usd(p.availableUsd)}, reserved ${usd(p.reservedUsd)}, settling ${usd(p.pendingSettlementUsd)}.`,
    ...funds,
    `Stale plans: ${p.stalePlans}${p.requiresReplanning ? " (replan_strategy retires them)" : ""}. Can execute now: ${p.canExecuteNow ? "yes" : "no"}${p.blockingReasons.length ? ` [${p.blockingReasons.join(", ")}]` : ""}.`,
    ...(p.waitingReason ? [`Waiting: ${untrusted(p.waitingReason, 300)}${p.nextCheckAt ? `; next check ${p.nextCheckAt}` : ""}.`] : []),
    `Next action: ${p.nextAction}.`,
    // A strategy with lanes: everything above is its own chain's lane; the others follow, each on its own wallet.
    ...(p.lanes ?? []).flatMap((l) => [
      `Lane ${CHAINS[l.chain].name} (wallet ${l.walletId}): USD total ${usd(l.totalUsd)}, available ${usd(l.availableUsd)}, reserved ${usd(l.reservedUsd)}, settling ${usd(l.pendingSettlementUsd)}; ${l.funds.map((f) => `${f.symbol ? untrusted(f.symbol, 16) : f.asset} ${f.available} available of ${f.total}`).join("; ") || "no funds"}.`,
      `  Can execute now: ${l.canExecuteNow ? "yes" : "no"}${l.blockingReasons.length ? ` [${l.blockingReasons.join(", ")}]` : ""}${l.waitingReason ? `; waiting: ${untrusted(l.waitingReason, 300)}${l.nextCheckAt ? `, next check ${l.nextCheckAt}` : ""}` : ""}. Next action: ${l.nextAction}.`,
    ]),
  ].join("\n");
}

export function replanTools(): Tool[] {
  return [
    defineTool({
      name: "inspect_strategy_state",
      title: "A strategy's money and plans, structured",
      description:
        "Per input asset: what the pot holds, what is free, what an earlier plan keeps for a token, what unsigned buys hold and what is signed and still settling (not reusable until it settles); the configuration version; plans left by earlier configurations (requiresReplanning); whether it can buy now, the blocking reasons as codes (MARKET_CLOSED, STRATEGY_DISABLED, SCHEDULE, STALE_PLAN, ...), the next check and the next action. Works for a disabled strategy too. Read-only.",
      inputSchema: { strategyId: idField("Strategy") },
      annotations: READ_ONLY,
      async run({ strategyId }, { api }) {
        const p = await api.get(`/api/strategies/${encodeURIComponent(strategyId)}/plan-state`, StrategyPlanState, { timeoutMs: 60_000 });
        return { text: planStateText(p), data: { state: p } };
      },
    }),
    defineTool({
      name: "replan_strategy",
      title: "Retire plans of an earlier configuration",
      description:
        "After the basket, weights or rules of a strategy changed: lists (dryRun true, the default) or retires (dryRun false) what earlier configurations left: unsigned buys are cancelled and their money goes back to the pot free; money kept for a token by an old plan is released; signed or sent buys are left to settle. The total never changes and nothing is bought: the next batch (or preview_batch) uses the current configuration. Editing a strategy through the API already does this; use it for data from an older version. dryRun false needs the admin scope.",
      inputSchema: {
        strategyId: idField("Strategy"),
        dryRun: z.boolean().default(true).describe("true: report only. false: retire the stale plans (admin scope)."),
      },
      annotations: CHANGES,
      // A dry run is open to every key; applying it is checked for the admin scope by the server.
      scope: "read",
      async run({ strategyId, dryRun }, { api }) {
        const r = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/replan`, { dryRun }, ReplanResult, { timeoutMs: 60_000 });
        const what = `${r.staleBuys.length} unsigned buy(s) and ${r.staleReservations.length} reservation(s) of earlier plans`;
        const head = r.dryRun
          ? `Dry run: ${what} would be retired; ${r.inFlight.length} buy(s) signed or sent would be left to settle.`
          : `Retired ${what}; ${r.inFlight.length} buy(s) signed or sent left to settle${r.cooldownCleared ? "; the retry-storm pause of the old plan was lifted" : ""}.`;
        return { text: `${head}\n${planStateText(r.state)}`, data: { result: r } };
      },
    }),
  ];
}
