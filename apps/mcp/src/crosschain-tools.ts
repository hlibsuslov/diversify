import {
  ChainKey,
  CrossChainPreview,
  LanePreview,
  StableCoin,
  type CrossChainPreview as PreviewT,
  type LanePreview as LanePreviewT,
  type RouteOption,
} from "@diversify/shared";
import { z } from "zod";
import { untrusted, usd } from "./format.ts";
import { READ_ONLY, defineTool, type Tool } from "./toolkit.ts";

/**
 * Cross-chain route comparison for an agent: read-only. Planning, approving and running a bridge is the owner's, in the panel;
 * no tool here moves, bridges or approves anything.
 */

const mins = (s: number) => (s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

function optionText(o: RouteOption): string {
  const head = `- ${o.kind}: ${untrusted(o.label, 120)} | ${o.feasible ? "priced" : "NOT feasible"}, ${o.executable ? "can run now" : "can't run now"}`;
  const cost = o.totalCostUsd === null ? "cost unknown" : `cost ${usd(o.totalCostUsd)} (${o.totalCostPct?.toFixed(2)}%)`;
  const time = o.timeSec ? `${mins(o.timeSec.min)} to ${mins(o.timeSec.max)}` : "no time";
  const lines = [`${head}; ${cost}; ${time}; ${o.operations} transaction(s)`];
  for (const c of o.costs) lines.push(`    ${untrusted(c.label, 100)}: ${c.usd === null ? "n/a" : usd(c.usd)}`);
  for (const b of o.blockers) lines.push(`    blocker: ${untrusted(b, 240)}`);
  for (const n of o.needs) lines.push(`    needs: ${untrusted(n, 120)}`);
  for (const r of o.risks) lines.push(`    risk: ${untrusted(r, 240)}`);
  return lines.join("\n");
}

export function previewText(p: PreviewT): string {
  return [
    `Routes for ${usd(p.amountUsd)} from ${p.sourceChain} into ${p.target.underlying ? untrusted(p.target.underlying, 16) : "the token"} (${p.speed} bridge transfers). Preview only: nothing was sent.`,
    `Cross-chain execution is ${p.settings.enabled ? "ON" : "OFF"} (owner's switch); bridge fee limit ${p.settings.maxBridgeFeePct}%, minimum gain to leave the local chain ${p.settings.minGainPct}%.`,
    ...(p.freeStableUsd !== null ? [`Free stablecoin on the paying wallet: ${usd(p.freeStableUsd)}.`] : []),
    ...p.options.map(optionText),
    p.recommended ? `Recommended: ${p.recommended.kind}. ${untrusted(p.recommended.reason, 300)}` : "No recommendation.",
    ...p.notes.map((n) => `Note: ${untrusted(n, 300)}`),
  ].join("\n");
}

const pct = (n: number | null) => (n === null ? "never within the limit" : `${n.toFixed(2)}%`);

export function lanesText(p: LanePreviewT): string {
  const d = p.plan;
  const lines = [
    `Lane split of the deposit (limit for a lane transfer: ${p.maxFeePct}% of what it moves). Preview only: nothing was sent.`,
    ...d.lanes.map((l) => `- ${l.chain}: ${(l.bps / 100).toFixed(2)}% = ${usd(l.usd)}${l.local ? " (stays: the money is already there)" : ""}`),
    ...d.transfers.map(
      (t) =>
        `Move ${usd(t.usd)} ${t.from.chain} ${t.from.coin} -> ${t.to.chain} ${t.to.coin} via ${t.providers.join(" + ")}: ${usd(t.costUsd)} (${t.costPct.toFixed(2)}%), about ${mins(t.timeSec)}, ${t.executable ? "runs only when cross-chain transfers are switched on" : "can't run on this engine yet"}`,
    ),
    ...d.waits.map((w) => `Waits: ${usd(w.usd)} ${w.from.chain} ${w.from.coin} -> ${w.toChain}. ${untrusted(w.reason, 200)}`),
    `Cost now: ${usd(d.costUsd)} (${d.costPct.toFixed(2)}% of the deposit).`,
    `Or deposit each share straight to its chain (no transfer, no fee): ${p.splitDeposit.map((s) => `${s.chain} ${usd(s.usd)}`).join(", ")}.`,
    "Scenarios (deposit asset, size: cost now; over time):",
    ...p.scenarios.map(
      (s) =>
        `- ${s.deposit.chain} ${s.deposit.coin} ${usd(s.usd)}: ${usd(s.costUsd)} (${s.costPct.toFixed(2)}%), waiting ${usd(s.waitingUsd)}; over time ${pct(s.steadyCostPct)}${s.executable ? "" : "; not runnable yet"}`,
    ),
    ...p.notes.map((n) => `Note: ${untrusted(n, 300)}`),
  ];
  return lines.join("\n");
}

/** Read-only: open to any API key scope (quotes and fee estimates only). */
export function crossChainTools(): Tool[] {
  return [
    defineTool({
      name: "preview_cross_chain_route",
      title: "Compare routes for buying an asset across chains",
      description:
        "Compares ways to put an amount of stablecoin into an asset: A) buy the token on the chain the money is on, B) another issuer's token of the same share on that chain (a different instrument, never substituted for you), C) a free balance of it the owner already holds on another chain (only a wallet's free residual, never another strategy's pot), D) bridge USDC with Circle CCTP and buy on the chain that lists it, F) wait and accumulate. Each route has its total cost (network fees, the bridge fee, destination gas, price impact from the last tradability assessment), time, number of transactions and risks. Local first: a cross-chain route is recommended only when it saves at least the owner's minimum gain and can run. Bridging is off unless the owner turned it on; Solana legs and BNB Smart Chain are plan-only or unsupported and say so. Tokens without a recent get_tradability are listed under 'needs'. Nothing is sent, signed or approved: planning and approving a bridge are the owner's, in the panel.",
      inputSchema: {
        sourceChain: ChainKey.describe("The chain the money is on."),
        amountUsd: z.number().positive().max(1_000_000).describe("How much to place, in USD of the chain's stablecoin."),
        chain: ChainKey.optional().describe("With token: the wanted token's chain."),
        token: z.string().min(1).max(100).optional().describe("With chain: the wanted token's address."),
        underlying: z
          .string()
          .min(1)
          .max(32)
          .optional()
          .describe("Instead of chain and token: a tokenized share's ticker, e.g. NVDA (every listed representation is compared)."),
        walletId: z.string().min(1).max(100).optional().describe("The paying wallet on the source chain: its free stablecoin is checked."),
        speed: z.enum(["standard", "fast"]).optional().describe("Bridge transfer: standard (no protocol fee, slower) or fast (a fee). Default standard."),
      },
      annotations: { ...READ_ONLY, openWorldHint: true },
      async run({ sourceChain, amountUsd, chain, token, underlying, walletId, speed }, { api }) {
        const target = underlying !== undefined ? { underlying } : { ...(chain !== undefined && { chain }), ...(token !== undefined && { token }) };
        const preview = await api.post(
          "/api/crosschain/preview",
          { sourceChain, amountUsd, target, ...(walletId !== undefined && { walletId }), ...(speed !== undefined && { speed }) },
          CrossChainPreview,
          { timeoutMs: 60_000 },
        );
        return { text: previewText(preview), data: { preview } };
      },
    }),
    defineTool({
      name: "preview_chain_lanes",
      title: "Price a basket spread over several chains",
      description:
        "For a basket whose tokens live on several chains (its weight per chain, 100% in all): splits a deposit of USDT or USDC landing on one chain over the chains by weight, and prices moving every other chain's share there (Relay intents, Circle CCTP for USDC, a same-chain swap into the coin a chain buys with). A share whose move would cost more than the limit waits for later deposits and says the size it waits for. Also prices the same basket fed from every stablecoin of its chains at a few sizes, with the cost now and over time, and the split deposit (each share sent straight to its chain: no fee). Arithmetic over a dated cost model; routes between chains are priced but may not run on this engine yet and say so. Nothing is sent.",
      inputSchema: {
        shares: z
          .array(z.object({ chain: ChainKey, bps: z.number().int().min(1).max(10_000) }))
          .min(1)
          .max(10)
          .describe("The basket's weight on each chain, basis points, 10000 in all; each chain once."),
        depositChain: ChainKey.describe("Where the deposit lands."),
        depositCoin: StableCoin.describe("USDT or USDC."),
        depositUsd: z.number().positive().max(1_000_000).describe("The deposit, USD."),
        maxFeePct: z.number().min(0.01).max(5).optional().describe("Most a lane transfer may cost, % of what it moves. Default: the owner's bridge fee limit."),
      },
      annotations: { ...READ_ONLY, openWorldHint: false },
      async run({ shares, depositChain, depositCoin, depositUsd, maxFeePct }, { api }) {
        const preview = await api.post(
          "/api/crosschain/lanes/preview",
          { shares, deposit: { chain: depositChain, coin: depositCoin, usd: depositUsd }, ...(maxFeePct !== undefined && { maxFeePct }) },
          LanePreview,
        );
        return { text: lanesText(preview), data: { preview } };
      },
    }),
  ];
}
