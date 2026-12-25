import {
  CHAINS,
  CHAIN_STABLES,
  NATIVE,
  OWNER_PICKED_STOCK_PROVIDERS,
  buyCostPct,
  normalizeAsset,
  type BridgeSpeed,
  type ChainKey,
  type CrossChainPreview,
  type CrossChainPreviewRequest,
  type CrossChainSettings,
  shareTicker,
  type RouteOption,
  type Tradability,
  type WalletResiduals,
} from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { CctpSupport } from "../chains/cctp/config.ts";
import type { Store, WalletRow } from "../db/store.ts";
import type { BridgeAdapter } from "./bridge-cctp.ts";
import type { PriceService } from "./prices.ts";
import { isCoinSymbol, representationsOf, type RepresentationGroup } from "./representations.ts";
import { lastTradability } from "./tradability.ts";

/**
 * The cross-chain route planner: where to put money so it ends up in a wanted asset, compared by what it costs, how long it
 * takes, how many transactions it needs and what can go wrong. Read-only, from quotes and fee estimates that already exist
 * (the last tradability assessments, the chains' fee estimates, Circle's fee for the transfer); it signs and sends nothing.
 *
 * Local first: buying on the chain the money is on wins unless a cross-chain route saves at least `minGainPct` of the amount.
 * USD figures are for comparing routes, never for building a transaction. Another strategy's money is never counted: only a
 * wallet's free residual.
 */

/** A cost of this share of the amount or more, mostly fixed network fees, is better waited out: a bigger amount pays them down. */
export const ACCUMULATE_ABOVE_PCT = 3;
/** An assessment older than this is used but called old: quotes age fast. */
const STALE_ASSESSMENT_MS = 6 * 3_600_000;

export interface PlanRep {
  chain: ChainKey;
  address: string;
  symbol: string | null;
  provider: string | null;
  halted: boolean;
  tradability: Tradability | null;
  /** The token the owner asked for (every listed representation counts as asked for when only the underlying was named). */
  requested: boolean;
}

export interface BridgeInfo {
  support: CctpSupport;
  /** Circle's fee for this route and speed, basis points; null when it couldn't be read. */
  feeBps: number | null;
  timeSec: { min: number; max: number } | null;
  error: string | null;
}

export interface Holding {
  chain: ChainKey;
  address: string;
  symbol: string | null;
  freeUsd: number;
  wallet: string;
}

export interface ChainCosts {
  enabled: boolean;
  /** One swap's network fee, USD (null: not readable now). */
  swapFeeUsd: number | null;
  /** The approval a token-paid swap sends first, USD; 0 on chains that need none. */
  approvalFeeUsd: number | null;
}

export interface PlanInputs {
  now: string;
  sourceChain: ChainKey;
  amountUsd: number;
  speed: BridgeSpeed;
  settings: CrossChainSettings;
  underlying: string | null;
  reps: PlanRep[];
  freeStableUsd: number | null;
  holdings: Holding[];
  costs: Partial<Record<ChainKey, ChainCosts>>;
  /** Keyed `${from}>${to}`. */
  bridges: Record<string, BridgeInfo>;
  notes: string[];
}

const TIME: Record<"evm" | "solana" | "mock", { min: number; max: number }> = {
  evm: { min: 15, max: 180 },
  solana: { min: 2, max: 60 },
  mock: { min: 1, max: 5 },
};
const usdText = (n: number) => `$${n >= 0.1 ? n.toFixed(2) : n.toPrecision(2)}`;
const round = (n: number) => Math.round(n * 10_000) / 10_000;
const sum = (xs: (number | null)[]): number | null => (xs.some((x) => x === null) ? null : round(xs.reduce<number>((a, x) => a + (x ?? 0), 0)));

interface BuyCost {
  ok: boolean;
  blockers: string[];
  needs: string[];
  risks: string[];
  impactUsd: number | null;
  feeUsd: number | null;
  approvalUsd: number | null;
}

/** What buying `rep` for `usd` costs on its own chain, from its last assessment: venue fees and impact (a quoted round trip, halved), and the network fees. */
function buyCost(rep: PlanRep, usd: number, costs: ChainCosts | undefined, nowIso: string): BuyCost {
  const out: BuyCost = { ok: false, blockers: [], needs: [], risks: [], impactUsd: null, feeUsd: null, approvalUsd: null };
  if (rep.halted) out.blockers.push("The issuer halted trading of this token");
  if (!costs?.enabled) out.blockers.push(`${CHAINS[rep.chain].name} is disabled on this server`);
  const t = rep.tradability;
  if (!t || t.sizes.length === 0) {
    out.needs.push(`get_tradability ${rep.chain} ${rep.address}`);
    out.blockers.push("Not assessed yet: its price impact at this size is unknown");
  } else {
    const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
    const size = sizes.find((s) => s.usd >= usd) ?? sizes[sizes.length - 1]!;
    if (size.status !== "TRADABLE" && size.status !== "TRADABLE_WITH_LIMITS") {
      out.blockers.push(`${size.status}${size.reason ? `: ${size.reason}` : ""} (assessed at ${usdText(size.usd)})`);
    } else {
      // ADR 0003: the larger of half the round trip and the buy's own impact (a DCA only buys).
      const oneWayPct = buyCostPct(size);
      if (oneWayPct === null) {
        out.needs.push(`get_tradability ${rep.chain} ${rep.address}`);
        out.blockers.push("The assessment has no price impact figure");
      } else {
        out.impactUsd = round((usd * Math.max(0, oneWayPct)) / 100);
        if (size.usd < usd) out.risks.push(`Assessed at ${usdText(size.usd)}, below ${usdText(usd)}: the impact may be higher at this size`);
        if (size.status === "TRADABLE_WITH_LIMITS") out.risks.push("Tradable only with limits: a thin market at this size");
      }
    }
    if (Date.parse(nowIso) - Date.parse(t.checkedAt) > STALE_ASSESSMENT_MS)
      out.risks.push(`The assessment from ${t.checkedAt.slice(0, 16).replace("T", " ")} UTC is old`);
  }
  out.feeUsd = costs?.swapFeeUsd ?? null;
  out.approvalUsd = costs?.approvalFeeUsd ?? null;
  if (costs?.enabled && (out.feeUsd === null || out.approvalUsd === null))
    out.blockers.push(`The network fee of ${CHAINS[rep.chain].name} can't be estimated now`);
  out.ok = out.blockers.length === 0;
  return out;
}

const tokenOf = (r: PlanRep) => ({ chain: r.chain, address: r.address, symbol: r.symbol, provider: r.provider });

function option(partial: Partial<RouteOption> & Pick<RouteOption, "kind" | "label">, amountUsd: number): RouteOption {
  const costs = partial.costs ?? [];
  const known = costs.every((c) => c.usd !== null);
  const total = known ? round(costs.reduce((a, c) => a + (c.usd ?? 0), 0)) : null;
  return {
    feasible: false,
    executable: false,
    blockers: [],
    token: null,
    chain: null,
    totalCostUsd: total,
    totalCostPct: total === null ? null : round((total / amountUsd) * 100),
    timeSec: null,
    operations: 0,
    steps: [],
    risks: [],
    needs: [],
    ...partial,
    costs,
  };
}

function localOption(i: PlanInputs, rep: PlanRep, kind: "local_buy" | "alternative_representation"): RouteOption {
  const costs = i.costs[rep.chain];
  const b = buyCost(rep, i.amountUsd, costs, i.now);
  const evm = CHAINS[rep.chain].kind === "evm";
  const symbol = rep.symbol ?? rep.address;
  const blockers = [...b.blockers];
  if (i.freeStableUsd !== null && i.freeStableUsd < i.amountUsd)
    blockers.push(`The wallet has only ${usdText(i.freeStableUsd)} of free stablecoin on ${CHAINS[rep.chain].name}`);
  const feasible = blockers.length === 0;
  return option(
    {
      kind,
      label:
        kind === "local_buy"
          ? `Buy ${symbol} on ${CHAINS[rep.chain].name}`
          : `Buy ${symbol} (${rep.provider ?? "another issuer"}) on ${CHAINS[rep.chain].name} instead`,
      feasible,
      executable: feasible,
      blockers,
      token: tokenOf(rep),
      chain: rep.chain,
      costs: [
        { code: "price_impact", label: "Price impact and venue fees (a quoted round trip, halved)", usd: b.impactUsd },
        { code: "swap_fee", label: "Network fee of the swap", usd: b.feeUsd },
        ...(evm ? [{ code: "approval_fee" as const, label: "Network fee of the approval", usd: b.approvalUsd }] : []),
      ],
      timeSec: TIME[CHAINS[rep.chain].kind],
      operations: evm ? 2 : 1,
      steps: [`${evm ? "Approve the exact amount, then swap" : "Swap"} stablecoin for ${symbol} on ${CHAINS[rep.chain].name}`],
      risks:
        kind === "alternative_representation"
          ? ["A different instrument: another issuer, other holder rights and other liquidity. It is never chosen for you", ...b.risks]
          : b.risks,
      needs: b.needs,
    },
    i.amountUsd,
  );
}

function existingOption(i: PlanInputs, h: Holding): RouteOption {
  const covers = h.freeUsd >= i.amountUsd;
  const symbol = h.symbol ?? h.address;
  return option(
    {
      kind: "existing_balance",
      label: `Use the ${symbol} already free on ${CHAINS[h.chain].name}`,
      feasible: covers,
      executable: covers,
      blockers: covers ? [] : [`Only ${usdText(h.freeUsd)} of ${usdText(i.amountUsd)} is free there`],
      token: { chain: h.chain, address: h.address, symbol: h.symbol, provider: null },
      chain: h.chain,
      costs: [],
      timeSec: { min: 0, max: 0 },
      operations: 0,
      steps: [`Nothing is bought or moved: ${usdText(h.freeUsd)} of ${symbol} is free in ${h.wallet}`],
      risks: [
        `The position stays on ${CHAINS[h.chain].name}: a token is never wrapped or bridged between chains here, only USDC is bridged`,
        "Free means no strategy's pot and no open trade claims it",
      ],
    },
    i.amountUsd,
  );
}

function bridgeOption(i: PlanInputs, rep: PlanRep): RouteOption {
  const info = i.bridges[`${i.sourceChain}>${rep.chain}`];
  const symbol = rep.symbol ?? rep.address;
  const blockers: string[] = [];
  const needs: string[] = [];
  const risks: string[] = [
    "Two transactions on two chains, never atomic: the USDC is burned on one and minted on the other once Circle attests it",
    "Between the burn and the mint the money is in transit; an interrupted bridge asks for the owner and resumes, it is never re-sent blindly",
  ];
  let feasible = true;
  if (!info) {
    return option(
      {
        kind: "bridge_then_buy",
        label: `Bridge USDC to ${CHAINS[rep.chain].name}, then buy ${symbol}`,
        blockers: ["No bridge information for this pair"],
        chain: rep.chain,
        token: tokenOf(rep),
      },
      i.amountUsd,
    );
  }
  if (!info.support.supported) {
    feasible = false;
    blockers.push(info.support.reason ?? "No route");
  } else if (info.feeBps === null) {
    feasible = false;
    blockers.push(info.error ?? "Circle's transfer fee couldn't be read");
  }
  const feePct = info.feeBps === null ? null : info.feeBps / 100;
  if (feePct !== null && feePct > i.settings.maxBridgeFeePct) {
    feasible = false;
    blockers.push(`The bridge fee is ${feePct.toFixed(3)}% of the amount, above your limit of ${i.settings.maxBridgeFeePct}%`);
  }
  const bridgeFeeUsd = feePct === null ? null : round((i.amountUsd * feePct) / 100);
  const net = i.amountUsd - (bridgeFeeUsd ?? 0);
  const src = i.costs[i.sourceChain];
  const dst = i.costs[rep.chain];
  const buy = buyCost(rep, net, dst, i.now);
  if (!buy.ok) {
    feasible = false;
    blockers.push(...buy.blockers);
  }
  needs.push(...buy.needs);
  if (i.freeStableUsd !== null && i.freeStableUsd < i.amountUsd) {
    feasible = false;
    blockers.push(`The wallet has only ${usdText(i.freeStableUsd)} of free stablecoin on ${CHAINS[i.sourceChain].name}`);
  }
  const srcEvm = CHAINS[i.sourceChain].kind === "evm";
  const dstEvm = CHAINS[rep.chain].kind === "evm";
  if (!src?.enabled) feasible = false;
  const costs: RouteOption["costs"] = [
    { code: "bridge_protocol_fee", label: `Circle's ${i.speed} transfer fee`, usd: bridgeFeeUsd },
    {
      code: "bridge_source_fee",
      label: `Network fees on ${CHAINS[i.sourceChain].name} (${srcEvm ? "approval and burn" : "burn"})`,
      usd: sum([src?.swapFeeUsd ?? null, srcEvm ? (src?.approvalFeeUsd ?? null) : 0]),
    },
    { code: "bridge_destination_fee", label: `Network fee of the mint on ${CHAINS[rep.chain].name}`, usd: dst?.swapFeeUsd ?? null },
    { code: "price_impact", label: "Price impact and venue fees of the purchase (a quoted round trip, halved)", usd: buy.impactUsd },
    { code: "swap_fee", label: `Network fee of the purchase on ${CHAINS[rep.chain].name}`, usd: buy.feeUsd },
    ...(dstEvm ? [{ code: "approval_fee" as const, label: "Network fee of the purchase's approval", usd: buy.approvalUsd }] : []),
  ];
  const executableByEngine = feasible && info.support.executable;
  const planOnly = feasible && !info.support.executable;
  if (planOnly && info.support.reason) blockers.push(info.support.reason);
  if (feasible && !i.settings.enabled) blockers.push("Cross-chain execution is off (Settings > Cross-chain): this is a plan only");
  const wait = info.timeSec ?? TIME[CHAINS[i.sourceChain].kind];
  const dstTime = TIME[CHAINS[rep.chain].kind];
  return option(
    {
      kind: "bridge_then_buy",
      label: `Bridge USDC to ${CHAINS[rep.chain].name}, then buy ${symbol}`,
      feasible,
      executable: executableByEngine && i.settings.enabled,
      blockers,
      token: tokenOf(rep),
      chain: rep.chain,
      costs,
      timeSec: { min: wait.min + dstTime.min * 3, max: wait.max + dstTime.max * 3 },
      operations: (srcEvm ? 2 : 1) + 1 + (dstEvm ? 2 : 1),
      steps: [
        `${srcEvm ? "Approve the exact amount, then burn" : "Burn"} USDC on ${CHAINS[i.sourceChain].name} (CCTP, ${i.speed})`,
        `Wait for Circle's attestation (${Math.round(wait.min / 60) || "<1"}–${Math.max(1, Math.round(wait.max / 60))} min)`,
        `Mint USDC on ${CHAINS[rep.chain].name}`,
        `Buy ${symbol} on ${CHAINS[rep.chain].name}${dstEvm ? " (approval, then swap)" : ""}`,
      ],
      risks: [...risks, ...buy.risks],
      needs,
    },
    i.amountUsd,
  );
}

function accumulateOption(i: PlanInputs): RouteOption {
  return option(
    {
      kind: "accumulate",
      label: "Wait: let the money accumulate",
      feasible: true,
      executable: true,
      costs: [{ code: "idle", label: "Nothing is spent now", usd: 0 }],
      steps: ["Keep the stablecoin where it is until a purchase costs a sane share of it (the fixed network fees shrink as the amount grows)"],
      risks: ["No exposure to the asset meanwhile", "The price may move before the purchase"],
    },
    i.amountUsd,
  );
}

export function planRoutes(i: PlanInputs): CrossChainPreview {
  const options: RouteOption[] = [];
  const requested = i.reps.filter((r) => r.requested);
  const others = i.reps.filter((r) => !r.requested);
  const here = (r: PlanRep) => r.chain === i.sourceChain;
  for (const r of requested.filter(here)) options.push(localOption(i, r, "local_buy"));
  for (const r of others.filter(here)) options.push(localOption(i, r, "alternative_representation"));
  const bestHolding = new Map<ChainKey, Holding>();
  for (const h of i.holdings.filter((x) => x.chain !== i.sourceChain)) {
    const prev = bestHolding.get(h.chain);
    if (!prev || h.freeUsd > prev.freeUsd) bestHolding.set(h.chain, h);
  }
  for (const h of bestHolding.values()) options.push(existingOption(i, h));
  for (const r of requested.filter((x) => !here(x))) options.push(bridgeOption(i, r));
  options.push(accumulateOption(i));

  const notes = [...i.notes, "Preview only: nothing was sent, signed or approved."];
  const money = (o: RouteOption) => o.totalCostUsd ?? Number.POSITIVE_INFINITY;
  const cheapest = (os: RouteOption[]) => [...os].sort((a, b) => money(a) - money(b))[0] ?? null;
  const usable = options.filter((o) => o.feasible && o.executable && o.kind !== "accumulate");

  // The baseline is the buy the owner asked for, here; an alternative issuer's token only when that one can't be bought: it is a different instrument.
  const asked = usable.filter((o) => o.kind === "local_buy");
  const baseline = cheapest(asked) ?? cheapest(usable.filter((o) => o.kind === "alternative_representation"));
  const cross = cheapest(usable.filter((o) => o.kind === "existing_balance" || o.kind === "bridge_then_buy"));
  let chosen: RouteOption | null = baseline;
  let reason = baseline ? "Local first: the purchase on the chain the money is on" : "";
  if (cross && baseline) {
    const gainPct = ((money(baseline) - money(cross)) / i.amountUsd) * 100;
    if (gainPct >= i.settings.minGainPct) {
      chosen = cross;
      reason = `It saves ${gainPct.toFixed(2)}% of the amount against the best local route, at least your minimum gain of ${i.settings.minGainPct}%`;
    } else {
      notes.push(
        `${cross.label} would save ${Math.max(0, gainPct).toFixed(2)}% of the amount; your minimum gain for leaving the local chain is ${i.settings.minGainPct}%`,
      );
    }
  } else if (cross && !baseline) {
    chosen = cross;
    reason = "No local route works for this asset; this is the cheapest that does";
  }
  // Routes that would win but can't run: said, not recommended.
  for (const o of options.filter((x) => x.kind === "bridge_then_buy" && x.feasible && !x.executable)) {
    const ref = baseline ?? null;
    const gain = ref ? ((money(ref) - money(o)) / i.amountUsd) * 100 : null;
    if (gain === null || gain >= i.settings.minGainPct) {
      notes.push(
        `${o.label} is priced but can't run now: ${o.blockers.join("; ") || "not executable"}${gain !== null ? ` (it would save ${gain.toFixed(2)}% of the amount)` : ""}`,
      );
    }
  }
  if (chosen && chosen.kind !== "accumulate" && chosen.totalCostPct !== null && chosen.totalCostPct > ACCUMULATE_ABOVE_PCT) {
    const variable = chosen.costs.filter((c) => c.code === "price_impact" || c.code === "bridge_protocol_fee").reduce((a, c) => a + (c.usd ?? 0), 0);
    // Mostly fixed network fees: a bigger amount makes them a smaller share, waiting helps. Mostly impact: waiting doesn't.
    if (chosen.totalCostUsd && (chosen.totalCostUsd - variable) / chosen.totalCostUsd >= 0.5) {
      reason = `The cheapest route costs ${chosen.totalCostPct.toFixed(1)}% of the amount, mostly fixed network fees: a larger amount pays them down`;
      chosen = options.find((o) => o.kind === "accumulate")!;
    }
  }
  if (!chosen) {
    chosen = options.find((o) => o.kind === "accumulate")!;
    reason = "No route is feasible and executable now; see each route's blockers";
  }
  return {
    generatedAt: i.now,
    sourceChain: i.sourceChain,
    amountUsd: i.amountUsd,
    speed: i.speed,
    settings: i.settings,
    target: { underlying: i.underlying, representations: i.reps.map((r) => ({ ...tokenOf(r), halted: r.halted })) },
    freeStableUsd: i.freeStableUsd,
    options,
    recommended: { kind: chosen.kind, reason },
    notes,
  };
}

// ------------------------------------------------------------------ gathering

export class PreviewError extends Error {
  readonly code: string;
  readonly nextAction: string | null;
  constructor(code: string, message: string, nextAction: string | null = null) {
    super(message);
    this.name = "PreviewError";
    this.code = code;
    this.nextAction = nextAction;
  }
}

export interface PreviewDeps {
  store: Store;
  chains: Pick<ChainRegistry, "get" | "enabled">;
  prices: Pick<PriceService, "valueUsd">;
  adapter: BridgeAdapter;
  /** A wallet's free money (engine/residuals.ts). */
  residuals(wallet: WalletRow): Promise<WalletResiduals>;
  now?: () => Date;
}

const ownerPicked = (provider: string | null): boolean => (OWNER_PICKED_STOCK_PROVIDERS as readonly string[]).includes(provider ?? "");

function resolveReps(store: Store, target: CrossChainPreviewRequest["target"]): { underlying: string | null; reps: PlanRep[] } {
  const toRep = (g: RepresentationGroup["representations"][number], requested: boolean): PlanRep => ({
    chain: g.chain as ChainKey,
    address: g.address,
    symbol: g.symbol,
    provider: g.provider,
    halted: g.halted,
    tradability: lastTradability(store, g.chain as ChainKey, g.address),
    requested,
  });
  if (target.underlying) {
    const wanted = target.underlying.trim().toUpperCase();
    const groups = representationsOf(store, target.underlying);
    // A coin's symbol (UNI) is not the company whose name contains it (Universal Display).
    const group = groups.find((g) => g.underlying === wanted) ?? (isCoinSymbol(store, wanted) ? undefined : groups[0]);
    if (!group)
      throw new PreviewError("not_found", `No tokenized share matches ${target.underlying}`, "Search the catalog (search_tokens), or name the token itself.");
    // A token of an issuer the owner picks (ADR 0027) is no answer to "this share": it is compared only when named itself.
    const reps = group.representations.filter((r) => !ownerPicked(r.provider)).map((r) => toRep(r, true));
    if (reps.length === 0)
      throw new PreviewError(
        "not_found",
        `${group.underlying} has only tokens of an issuer the engine never chooses`,
        "Name the token itself, by chain and address, if the owner picked it.",
      );
    return { underlying: group.underlying, reps };
  }
  const chain = target.chain!;
  const address = normalizeAsset(chain, target.token!);
  const token = store.getToken(chain, address);
  if (!token)
    throw new PreviewError(
      "not_in_catalog",
      `${address} is not in the catalog of ${CHAINS[chain].name}`,
      "Find it with search_tokens, or have it imported first.",
    );
  const ticker = shareTicker(token) || null;
  const group = ticker ? representationsOf(store, ticker).find((g) => g.underlying === ticker) : undefined;
  const reps = (group?.representations ?? [])
    .map((r) => toRep(r, r.chain === chain && r.address === address))
    .filter((r) => r.requested || !ownerPicked(r.provider));
  if (!reps.some((r) => r.requested)) {
    reps.unshift({
      chain,
      address,
      symbol: token.symbol,
      provider: token.stock?.provider ?? null,
      halted: token.stock?.halted ?? false,
      tradability: lastTradability(store, chain, address),
      requested: true,
    });
  }
  return { underlying: ticker, reps };
}

export async function previewCrossChain(deps: PreviewDeps, req: CrossChainPreviewRequest): Promise<CrossChainPreview> {
  const settings = deps.store.getSettings().crossChain;
  const speed = req.speed ?? "standard";
  const now = (deps.now?.() ?? new Date()).toISOString();
  if (!deps.chains.enabled(req.sourceChain)) {
    throw new PreviewError("chain_disabled", `${CHAINS[req.sourceChain].name} is disabled on this server`, "Pick an enabled chain (get_capabilities).");
  }
  const { underlying, reps } = resolveReps(deps.store, req.target);
  const notes: string[] = [];
  const chainsInvolved = [...new Set<ChainKey>([req.sourceChain, ...reps.map((r) => r.chain)])];

  const costs: Partial<Record<ChainKey, ChainCosts>> = {};
  for (const chain of chainsInvolved) {
    if (!deps.chains.enabled(chain)) {
      costs[chain] = { enabled: false, swapFeeUsd: null, approvalFeeUsd: null };
      continue;
    }
    const driver = deps.chains.get(chain);
    const usd = async (v: bigint) => deps.prices.valueUsd(chain, NATIVE, v).catch(() => null);
    const swap = await driver.estimateSwapFee("standard").catch(() => null);
    const approval = driver.estimateApprovalFee ? await driver.estimateApprovalFee("standard").catch(() => null) : 0n;
    costs[chain] = {
      enabled: true,
      swapFeeUsd: swap === null ? null : await usd(swap),
      approvalFeeUsd: approval === null ? null : await usd(approval),
    };
  }

  const bridges: Record<string, BridgeInfo> = {};
  const usdcUnits = BigInt(Math.max(1, Math.round(req.amountUsd * 1_000_000)));
  for (const rep of reps) {
    if (rep.chain === req.sourceChain || bridges[`${req.sourceChain}>${rep.chain}`]) continue;
    const support = deps.adapter.support(req.sourceChain, rep.chain);
    let feeBps: number | null = null;
    let timeSec: BridgeInfo["timeSec"] = null;
    let error: string | null = null;
    if (support.supported) {
      try {
        const q = await deps.adapter.quote({ from: req.sourceChain, to: rep.chain, amount: usdcUnits, speed });
        feeBps = q.feeBps;
        timeSec = q.timeSec;
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    bridges[`${req.sourceChain}>${rep.chain}`] = { support, feeBps, timeSec, error };
  }

  // The paying wallet's free stablecoin, and what the owner's wallets on the other chains hold free of the wanted tokens.
  let freeStableUsd: number | null = null;
  if (req.walletId) {
    const w = deps.store.getWallet(req.walletId);
    if (!w) throw new PreviewError("not_found", "Wallet not found");
    if (w.chain !== req.sourceChain) throw new PreviewError("wallet_chain", `That wallet is on ${CHAINS[w.chain].name}, not ${CHAINS[req.sourceChain].name}`);
    try {
      const stable = CHAIN_STABLES[req.sourceChain][0];
      const row = stable ? (await deps.residuals(w)).assets.find((a) => a.asset === normalizeAsset(req.sourceChain, stable.address)) : undefined;
      freeStableUsd = row ? Number(BigInt(row.free) > 0n ? BigInt(row.free) : 0n) / 10 ** row.decimals : 0;
    } catch (err) {
      notes.push(`The wallet's free balance couldn't be read (${err instanceof Error ? err.message.slice(0, 120) : "error"}); the check is skipped`);
    }
  }
  const holdings: Holding[] = [];
  const wanted = new Map(reps.filter((r) => r.chain !== req.sourceChain).map((r) => [`${r.chain}:${r.address}`, r]));
  const wallets = deps.store.listWallets().filter((w) => w.chain !== req.sourceChain && reps.some((r) => r.chain === w.chain));
  for (const w of wallets.slice(0, 6)) {
    if (!deps.chains.enabled(w.chain)) continue;
    try {
      for (const a of (await deps.residuals(w)).assets) {
        const rep = wanted.get(`${w.chain}:${a.asset}`);
        const free = BigInt(a.free);
        if (!rep || free <= 0n || a.usdValue === null || BigInt(a.balance) === 0n) continue;
        holdings.push({
          chain: w.chain,
          address: a.asset,
          symbol: rep.symbol,
          freeUsd: round((a.usdValue * Number(free)) / Number(BigInt(a.balance))),
          wallet: w.label,
        });
      }
    } catch (err) {
      notes.push(`${w.label}: holdings couldn't be read (${err instanceof Error ? err.message.slice(0, 120) : "error"})`);
    }
  }

  return planRoutes({
    now,
    sourceChain: req.sourceChain,
    amountUsd: req.amountUsd,
    speed,
    settings,
    underlying,
    reps,
    freeStableUsd,
    holdings,
    costs,
    bridges,
    notes,
  });
}
