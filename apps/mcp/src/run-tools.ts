import { z } from "zod";
import { CHAINS, NATIVE, Preflight, Run, type Run as RunT } from "@diversify/shared";
import { costsText, untrusted, usd } from "./format.ts";
import { ADDS, READ_ONLY, SAFE_WRITE, SPENDS, ToolError, defineTool, idField, type Tool } from "./toolkit.ts";

/**
 * One-time runs for agents: check, plan, get the human's yes, execute, follow. Each step answers with everything the next one
 * needs (ids, the plan's hash, bounds, blockers with what to do), so nothing has to be asked for twice.
 */

function blockersText(p: z.infer<typeof Preflight>): string {
  return p.blockers.length ? p.blockers.map((b) => `- ${b.code}: ${untrusted(b.message, 200)}. Next: ${b.nextAction}`).join("\n") : "No blocker.";
}

export function preflightText(p: z.infer<typeof Preflight>): string {
  const free = p.funding.map((f) => `${f.symbol ? untrusted(f.symbol, 16) : f.asset} ${f.available} base units free (${usd(f.availableUsd)})`);
  const states = new Map<string, number>();
  for (const a of p.readiness.assets) states.set(a.state, (states.get(a.state) ?? 0) + 1);
  return [
    ...(p.lanes
      ? [
          `Strategy with lanes: this is the ${CHAINS[p.chain].name} lane, paying from wallet ${p.wallet.id}. Wallets of the lanes: ${p.lanes.map((l) => `${CHAINS[l.chain].name} ${l.walletId}`).join("; ")}.`,
        ]
      : []),
    `Mode ${p.tradingMode.toUpperCase()}${p.signs ? " (buys are signed)" : " (paper: nothing is signed)"}, emergency stop ${p.killSwitch ? "ON" : "off"}, vault ${p.vaultUnlocked ? "unlocked" : "LOCKED"}, chain ${p.chainHealthy ? "healthy" : `not healthy${p.chainError ? `: ${untrusted(p.chainError, 160)}` : ""}`}.`,
    `Free on the wallet: ${free.length ? free.join("; ") : "nothing"}.`,
    `Basket tokens: ${[...states].map(([s, n]) => `${n} ${s}`).join(", ")}.`,
    ...(p.allocation ? [`Batch size: ${p.allocation.note} (limited by ${p.allocation.limitedBy}).`] : []),
    blockersText(p),
  ].join("\n");
}

export function runText(r: RunT): string {
  const lines = [
    `Run ${r.id}: ${r.status.toUpperCase()}${r.error ? ` (${untrusted(r.error, 200)})` : ""}`,
    `Bounds: ${r.bounds.amount} base units of ${r.bounds.asset === NATIVE ? "the chain's coin" : r.bounds.asset}, ${r.bounds.tokens.length} token(s), network fees at most ${r.bounds.maxFeesUsd === null ? "n/a" : usd(r.bounds.maxFeesUsd)}, mode ${r.bounds.mode.toUpperCase()}, valid until ${r.bounds.expiresAt}.`,
    `planHash: ${r.planHash}`,
    ...(r.costs ? [costsText(r.costs, r.preflight.chain)] : []),
  ];
  if (!r.report) {
    for (const l of r.legs) {
      const name = l.symbol ? untrusted(l.symbol, 24) : l.token;
      lines.push(
        `- ${l.action === "kept" ? "KEPT" : l.check && !l.check.ok ? `buy (executor would hold it back: ${l.check.code})` : "buy"} ${name}: ${l.amountIn} base units (${usd(l.usdValue)})${l.priceImpactBps !== null ? `, impact ${(l.priceImpactBps / 100).toFixed(2)}%` : ""}${l.reason ? `; ${untrusted(l.reason, 200)}` : ""}`,
      );
    }
  } else {
    const rep = r.report;
    lines.push(
      `Report: ${rep.confirmed} confirmed, spent ${rep.spent}, returned to the pot ${rep.returnedToPot}, in flight ${rep.inFlight} (base units), fees ${usd(rep.feesUsd)}${rep.done ? "" : ". Still running: call get_run_status again."}`,
    );
    for (const l of rep.legs) {
      const name = l.symbol ? untrusted(l.symbol, 24) : (l.token ?? "?");
      lines.push(`- ${name}: ${l.status}${l.txHash ? ` tx ${l.txHash}` : ""}${l.status !== "confirmed" && l.error ? `; ${untrusted(l.error, 200)}` : ""}`);
    }
  }
  return lines.join("\n");
}

const assetField = z
  .string()
  .min(1)
  .describe("What pays: the token address on the strategy's chain, or \"native\" for the chain's coin. Pick one of preflight_strategy's free balances.");

const walletField = idField("Wallet")
  .optional()
  .describe(
    "Only for a strategy with a basket on several chains: the wallet of one of its lanes (preflight lists them), to read or run that lane. Left out: the strategy's own wallet.",
  );

/** Read-only: the check before a run and the state of runs. */
export function runReadTools(): Tool[] {
  return [
    defineTool({
      name: "preflight_strategy",
      title: "Check whether a strategy can run now",
      description:
        "Everything that decides whether a strategy's basket can be bought now, in one answer: trading mode (and whether buys are signed), emergency stop, vault, chain health, what the wallet holds that no pot claims (the balances a one-time run can spend), each basket token's readiness (ready, no route, no reference price, waiting for the session or for coin, ...) and every blocker with a code and the next action. Read-only, no quotes. Start a one-time run here.",
      inputSchema: { strategyId: idField("Strategy"), walletId: walletField },
      annotations: READ_ONLY,
      async run({ strategyId, walletId }, { api }) {
        const query = walletId ? `?walletId=${encodeURIComponent(walletId)}` : "";
        const p = await api.get(`/api/strategies/${encodeURIComponent(strategyId)}/preflight${query}`, Preflight, { timeoutMs: 60_000 });
        return { text: preflightText(p), data: { preflight: p } };
      },
    }),
    defineTool({
      name: "get_run_status",
      title: "State and report of a one-time run",
      description:
        "A one-time run's status (planned, confirmed, executing, done, expired, superseded), its bounds and plan, and once it executes the report: each buy with its status, transaction hash and the reason one was skipped, what was spent, what went back to the strategy's pot (kept for the tokens that couldn't be bought) and what is still in flight. Call it until report.done is true.",
      inputSchema: { runId: idField("Run") },
      annotations: READ_ONLY,
      async run({ runId }, { api }) {
        const r = await api.get(`/api/runs/${encodeURIComponent(runId)}`, Run);
        return { text: runText(r), data: { run: r } };
      },
    }),
  ];
}

/** Admin scope: plan, confirm and execute a one-time run. */
export function runAdminTools(): Tool[] {
  return [
    defineTool({
      name: "prepare_run",
      title: "Plan a one-time run",
      description:
        "Plans one batch of a strategy's basket from money already free on its wallet, without switching the strategy on: the buys at the strategy's weights (quoted now), the tokens that can't be bought (their share stays in the pot for them), and the bounds a confirmation covers: amount, tokens, the most the network fees may cost, mode (PAPER or LIVE) and expiry (10 minutes). Nothing moves. Show the plan to the human, then confirm_run with its planHash once they agree. Needs the admin scope.",
      inputSchema: {
        strategyId: idField("Strategy"),
        asset: assetField,
        amount: z
          .string()
          .regex(/^(\d+|max)$/)
          .describe('Base units of the asset, or "max" for everything of it free on the wallet.'),
        walletId: walletField,
      },
      annotations: ADDS,
      async run({ strategyId, asset, amount, walletId }, { api }) {
        const r = await api.post("/api/runs", { strategyId, asset, amount, ...(walletId ? { walletId } : {}) }, Run, { timeoutMs: 120_000 });
        return {
          text: `${runText(r)}\nNext: show this plan to the human; if they agree, confirm_run with runId ${r.id} and planHash ${r.planHash}${r.bounds.mode === "live" ? " and acknowledgeLive true (LIVE: real funds)" : ""}.`,
          data: { run: r },
        };
      },
    }),
    defineTool({
      name: "confirm_run",
      title: "Confirm a one-time run",
      description:
        "Records the human's approval of exactly one planned run (its planHash), once. Call it only after the human agreed to that plan. A LIVE run also needs acknowledgeLive: true (real funds move). The approval covers every technical step inside the run (approvals, token accounts, the swaps) and nothing beyond its bounds. Needs the admin scope.",
      inputSchema: {
        runId: idField("Run"),
        planHash: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .describe("The planHash prepare_run returned for the plan the human approved."),
        acknowledgeLive: z.boolean().optional().describe("true when the plan's mode is LIVE and the human knows real funds move."),
      },
      annotations: SAFE_WRITE,
      async run({ runId, planHash, acknowledgeLive }, { api }) {
        const r = await api.post(`/api/runs/${encodeURIComponent(runId)}/confirm`, { planHash, ...(acknowledgeLive ? { acknowledgeLive } : {}) }, Run);
        return { text: `${runText(r)}\nNext: execute_run with runId ${r.id} before ${r.bounds.expiresAt}.`, data: { run: r } };
      },
    }),
    defineTool({
      name: "execute_run",
      title: "Execute a confirmed one-time run",
      description:
        "Starts a confirmed run: it is checked again against its bounds (amount free on the wallet, tokens, fees, mode); if anything material changed it is refused with plan_changed and needs a new prepare_run and a new approval. Otherwise the batch starts and this returns at once with status executing: follow it with get_run_status. Calling it twice starts nothing twice. In LIVE mode this trades real funds. The run's whole amount counts toward the owner's daily limit for buying by keys (get_permissions shows what is left). Needs the admin scope.",
      inputSchema: { runId: idField("Run") },
      // Calling it twice starts nothing twice.
      annotations: { ...SPENDS, idempotentHint: true },
      async run({ runId }, { api }) {
        const r = await api.post(`/api/runs/${encodeURIComponent(runId)}/execute`, {}, Run, { timeoutMs: 120_000 });
        if (r.status !== "executing" && r.status !== "done") throw new ToolError(`The run is ${r.status}.`, "Read it with get_run_status.");
        return { text: `${runText(r)}\nNext: get_run_status with runId ${r.id} until the report is done.`, data: { run: r } };
      },
    }),
  ];
}
