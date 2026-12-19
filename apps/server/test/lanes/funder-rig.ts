import { DEFAULT_CROSS_CHAIN, type Strategy } from "@diversify/shared";
import { encodeFunctionData, parseAbi, type Hex } from "viem";
import { RELAY_CHAIN_INFO, RELAY_EVM_DEPOSITORY, RELAY_EVM_ROUTERS, relayStable, type RelayMove } from "../../src/chains/relay/contracts.ts";
import type { RelayQuoteResult } from "../../src/chains/relay/client.ts";
import type { RelayQuote, RelayStatusAnswer } from "../../src/chains/relay/schema.ts";
import { policyHashOf, type LaneQuoter } from "../../src/engine/lane-funder.ts";
import { insertLaneApproval, lanesHashOf } from "../../src/db/bridge-store.ts";
import type { Store } from "../../src/db/store.ts";
import type { WalletRow } from "../../src/db/store.ts";
import { cloneQuote, fixture, reseal } from "../relay/fixtures.ts";
import { bootLanes, deriveWallet, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

export const ETH_TOKEN = `0x${"1".repeat(40)}`;
export const BSC_TOKEN = `0x${"2".repeat(40)}`;
export const usd = (n: number): bigint => BigInt(Math.round(n * 1e6));

const APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const DEPOSIT = parseAbi(["function depositErc20(address depositor, address token, uint256 amount, bytes32 id)"]);

export interface QuoteOptions {
  nowSec: number;
  /** How much of the amount the quote costs, basis points of the dollar value (default 10). */
  costBps?: number;
  /** How far under the quote the order's floor sits, basis points (default 30). */
  slipBps?: number;
  /** Seconds the order is good for (default 3,600). */
  ttlSec?: number;
  /** Leave out the approval, as Relay does when the allowance is already enough. */
  noApprove?: boolean;
}

const scale = (units: bigint, from: number, to: number): bigint => (to >= from ? units * 10n ** BigInt(to - from) : units / 10n ** BigInt(from - to));

/**
 * A Relay quote of the shape the recorded ones have (an EVM approval and `depositErc20`, one order), for any pair of EVM stablecoins
 * and any wallets: the recorded Ethereum to BNB Smart Chain quote with its addresses, amounts, calldata and deadlines rewritten, and its
 * order id recomputed. It passes verifyRelayQuote for exactly the move it was made for.
 */
export function relayQuote(move: RelayMove, o: QuoteOptions): RelayQuote {
  const q = cloneQuote(fixture("ethereum-usdt-to-bsc-usdc-10"));
  const origin = RELAY_CHAIN_INFO[move.originChain];
  const dest = RELAY_CHAIN_INFO[move.destChain];
  const src = relayStable(move.originChain, move.originCurrency)!;
  const dst = relayStable(move.destChain, move.destCurrency)!;
  const depository = RELAY_EVM_DEPOSITORY[move.originChain]!;
  const router = `0x${"0".repeat(24)}${RELAY_EVM_ROUTERS[move.destChain]![1]!.slice(2)}` as Hex;
  const originRouter = `0x${"0".repeat(24)}${RELAY_EVM_ROUTERS[move.originChain]![1]!.slice(2)}` as Hex;
  const out = (scale(move.amount, src.decimals, dst.decimals) * BigInt(10_000 - (o.costBps ?? 10))) / 10_000n;
  const floor = (out * BigInt(10_000 - (o.slipBps ?? 30))) / 10_000n;
  const deadline = o.nowSec + (o.ttlSec ?? 3_600);

  q.requestId = `0x${[...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
  q.details.sender = move.user;
  q.details.recipient = move.recipient;
  q.details.currencyIn = { currency: { chainId: origin.relayChainId, address: move.originCurrency }, amount: move.amount.toString() };
  q.details.currencyOut = { currency: { chainId: dest.relayChainId, address: move.destCurrency }, amount: out.toString(), minimumAmount: floor.toString() };

  const approveCall = encodeFunctionData({ abi: APPROVE, functionName: "approve", args: [depository as Hex, move.amount] });
  const depositCall = encodeFunctionData({
    abi: DEPOSIT,
    functionName: "depositErc20",
    args: [move.user as Hex, move.originCurrency as Hex, move.amount, `0x${"00".repeat(32)}`],
  });
  const tx = (id: string, to: string, data: Hex) => ({
    status: "incomplete",
    data: { from: move.user, to, data, value: "0", chainId: origin.relayChainId },
    ...(id === "deposit" ? { check: { endpoint: "", method: "GET" } } : {}),
  });
  q.steps = [
    ...(o.noApprove ? [] : [{ id: "approve", kind: "transaction", items: [tx("approve", move.originCurrency, approveCall)] }]),
    { id: "deposit", kind: "transaction", items: [tx("deposit", depository, depositCall)] },
  ] as unknown as RelayQuote["steps"];

  const v2 = q.protocol!.v2;
  v2.orderData.inputs = [
    {
      payment: { chainId: origin.protocolChainId, currency: move.originCurrency, amount: move.amount.toString(), weight: "1" },
      refunds: [
        { chainId: origin.protocolChainId, recipient: move.refundTo, currency: move.originCurrency, minimumAmount: "0", deadline, extraData: originRouter },
        { chainId: dest.protocolChainId, recipient: move.recipient, currency: move.destCurrency, minimumAmount: "0", deadline, extraData: router },
      ],
    },
  ];
  v2.orderData.output = {
    chainId: dest.protocolChainId,
    payments: [{ recipient: move.recipient, currency: move.destCurrency, minimumAmount: floor.toString(), expectedAmount: out.toString() }],
    calls: [],
    deadline,
    extraData: router,
  };
  v2.paymentDetails = { chainId: origin.protocolChainId, depository, currency: move.originCurrency, amount: move.amount.toString() };
  return reseal(q);
}

/** Relay, without a network: quotes are made for what is asked (and recorded), statuses are what the test says. */
export class FakeRelay implements LaneQuoter {
  readonly asked: RelayMove[] = [];
  options: Partial<QuoteOptions> = {};
  /** Runs while a quote is being "read" (a deposit may land meanwhile). */
  during: (() => void | Promise<void>) | null = null;
  error: Error | null = null;
  statuses = new Map<string, RelayStatusAnswer>();
  now: () => number = () => Date.now();

  async quote(move: RelayMove): Promise<RelayQuoteResult> {
    this.asked.push(move);
    await this.during?.();
    if (this.error) throw this.error;
    return { quote: relayQuote(move, { nowSec: Math.floor(this.now() / 1000), ...this.options }), api: "v3", receivedAtMs: this.now(), sunset: null };
  }

  async status(requestId: string): Promise<RelayStatusAnswer> {
    return this.statuses.get(requestId) ?? { status: "pending", failReason: null, refundFailReason: null };
  }

  answer(requestId: string, status: RelayStatusAnswer["status"], txHashes: string[] = []): void {
    this.statuses.set(requestId, { status, txHashes, failReason: null, refundFailReason: null });
  }
}

export interface LaneWorld {
  rig: LaneRig;
  strategy: Strategy;
  eth: WalletRow;
  bsc: WalletRow;
}

/** An app with a strategy on Ethereum and BNB Smart Chain (60/40 unless `items` say otherwise), the owner's switches on and a live engine. */
export async function laneWorld(
  items: { token: string; weightBps: number; chain?: "bsc" }[] = [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
  ],
): Promise<LaneWorld> {
  const rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  await withSeed(rig);
  const ethWallet = await deriveWallet(rig, "ethereum");
  const basket = await makeBasket(rig, "ethereum", items);
  const strategy = await makeStrategy(rig, ethWallet.id, basket.id);
  stubLaneChains(rig.app);
  const store = rig.app.store;
  store.updateSettings({
    crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: true, autoLanes: true, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000 },
    tradingMode: "live",
  });
  const eth = store.getWallet(ethWallet.id)!;
  const bsc = store.getWallet(strategy.lanes.find((l) => l.chain === "bsc")!.walletId)!;
  // As after the owner's one approval (ADR 0005): the tests of what a transfer does start there.
  approveLanes(store, strategy.id);
  return { rig, strategy, eth, bsc };
}

/** The owner's approval of a strategy's current lanes under the current live policy, as the approve route records it. */
export function approveLanes(store: Store, strategyId: string): void {
  // The strategy exists: the caller just made it.
  const s = store.getStrategy(strategyId)!;
  insertLaneApproval(store, {
    strategyId,
    lanesHash: lanesHashOf(store.lanesOf(s).map((l) => l.chain)),
    policyHash: policyHashOf(store.getSettings().crossChain, "live"),
    opId: "test",
    approvedBy: "owner",
    approvedAt: new Date().toISOString(),
  });
}

export const ethUsdc = () => stable("ethereum", "USDC");
export const bscUsdt = () => stable("bsc", "USDT");
