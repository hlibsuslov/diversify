import { verifyRelayQuote } from "../chains/relay/checks.ts";
import type { Config } from "../config.ts";
import { getBridgeOp, insertLaneApproval, lanesHashOf, transitionBridgeOp, type BridgeOpRow } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";
import { LANE_START_DEADLINE_MS } from "./bridge.ts";
import { LANE_QUOTE_MAX_AGE_MS, relayMoveOf } from "./bridge-relay.ts";
import type { EventBus } from "./events.ts";
import { policyHashOf } from "./lane-funder.ts";

/** Within this of its order's deadline a quote counts as expired (the stepper's send margin). */
const SEND_MARGIN_SEC = 60;

export class LaneApprovalError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface LaneApprovalDeps {
  store: Store;
  config: Pick<Config, "allowLive">;
  bus: Pick<EventBus, "log">;
  now?: () => number;
}

/**
 * The owner approves a strategy's proposed lane transfer (ADR 0005): the first live one, or the first after its policy or its lanes
 * changed. The caller has checked that this is the owner's session; nothing here is reachable by an API key.
 *
 * Everything that decides whether money may move is read again: both switches, the emergency stop, live trading, the strategy (active,
 * its own switch on), the policy and the lanes the proposal was made under, and the stored quote (verifyRelayQuote). Then ONE
 * transaction records the approval and approves the transfer with the usual start deadline; the stepper re-checks all of it before it
 * signs. A changed policy or set of lanes ends the proposal (its money is owed again). An expired quote records the approval and ends
 * the proposal with nothing sent: the funder's next quote then starts by policy within the limits.
 */
export async function approveLaneProposal(deps: LaneApprovalDeps, id: string, planHash: string, by: string, ip: string | null): Promise<BridgeOpRow> {
  const { store } = deps;
  const now = deps.now?.() ?? Date.now();
  const op = getBridgeOp(store, id);
  if (!op) throw new LaneApprovalError(404, "not_found", "Bridge operation not found");
  const lane = op.plan.lane;
  if (op.kind !== "lane" || op.mode !== "live" || !op.strategyId || !lane) throw new LaneApprovalError(400, "not_lane", "This is not a live lane transfer");
  if (op.state !== "PLANNED") throw new LaneApprovalError(409, "bad_state", `The transfer is ${op.state}; only a proposal waiting for you can be approved`);
  if (op.planHash !== planHash) throw new LaneApprovalError(409, "plan_changed", "The plan hash is not this transfer's: read it again before approving");

  const settings = store.getSettings();
  const cc = settings.crossChain;
  if (!cc.enabled || !cc.autoLanes) throw new LaneApprovalError(409, "cross_chain_disabled", "Moves between chains are off in Settings › Cross-chain");
  if (settings.killSwitch) throw new LaneApprovalError(409, "kill_switch", "The emergency stop is on");
  if (!(deps.config.allowLive && settings.tradingMode === "live")) throw new LaneApprovalError(409, "not_live", "Live trading is off: turn it on first");
  const strategy = store.getStrategy(op.strategyId);
  if (!strategy || strategy.lifecycle !== "active") throw new LaneApprovalError(409, "strategy_inactive", "The strategy is not active");
  if (!strategy.laneTransfers) throw new LaneApprovalError(409, "lane_transfers_off", "Moves between chains are off for this strategy");

  const lanesHash = lanesHashOf(store.lanesOf(strategy).map((l) => l.chain));
  const policyHash = policyHashOf(cc, "live");
  if (lane.lanesHash !== lanesHash || lane.policyHash !== policyHash) {
    // Approving numbers made under another policy would approve the new one blind: the proposal ends, the funder proposes again.
    transitionBridgeOp(store, id, ["PLANNED"], {
      state: "FAILED",
      error: "The limits or the strategy's chains changed since it was proposed; nothing was sent",
      note: null,
    });
    deps.bus.log("warn", "lanes.proposal_changed", `Lane proposal ${id} ended: the policy or the lanes changed before it was approved`, {
      operationId: id,
      strategyId: strategy.id,
      by,
    });
    throw new LaneApprovalError(409, "policy_changed", "The limits or the strategy's chains changed since this was proposed: a new proposal follows");
  }

  const audit = { by, ip, strategyId: strategy.id, operationId: id, lanesHash, policyHash, quotedAt: new Date(lane.quote.quotedAt).toISOString() };
  const approvedAt = new Date(now).toISOString();
  const record = () => insertLaneApproval(store, { strategyId: strategy.id, lanesHash, policyHash, opId: id, approvedBy: by, approvedAt });

  let expired = now - lane.quote.quotedAt > LANE_QUOTE_MAX_AGE_MS || now / 1000 >= lane.quote.expiresAt - SEND_MARGIN_SEC;
  if (!expired) {
    const source = store.getWallet(op.sourceWalletId);
    const dest = store.getWallet(op.destWalletId);
    if (!source || !dest) throw new LaneApprovalError(409, "quote_refused", "A wallet of this transfer is gone");
    const verdict = await verifyRelayQuote(lane.quote.raw, {
      ...relayMoveOf({
        sourceChain: op.sourceChain,
        destChain: op.destChain,
        sourceAsset: op.sourceAsset,
        destAsset: op.destAsset,
        amount: BigInt(op.amount),
        sourceAddress: source.address,
        destAddress: dest.address,
      }),
      maxFeePct: cc.maxBridgeFeePct,
      now: Math.floor(now / 1000),
    });
    if (!verdict.ok && verdict.code !== "expired") throw new LaneApprovalError(409, "quote_refused", `Relay's quote no longer passes: ${verdict.reason}`);
    expired = !verdict.ok;
  }

  if (expired) {
    const ended = store.transaction(() => {
      record();
      const failed = transitionBridgeOp(store, id, ["PLANNED"], {
        state: "FAILED",
        approvedBy: by,
        approvedAt,
        error: "Approved after its quote expired; nothing was sent. The next quote starts by policy within your limits",
        note: null,
      });
      if (!failed) throw new LaneApprovalError(409, "bad_state", "The transfer changed while it was approved: read it again");
      return failed;
    });
    deps.bus.log("warn", "lanes.approved", `Lane transfers of '${strategy.name}' approved by ${by}`, audit);
    deps.bus.log("warn", "lanes.proposal_expired", `Lane proposal ${id} was approved after its quote expired: the next quote starts by policy`, audit);
    return ended;
  }

  const approved = store.transaction(() => {
    record();
    const next = transitionBridgeOp(store, id, ["PLANNED"], {
      state: "APPROVED",
      approvedBy: by,
      approvedAt,
      deadlineAt: new Date(now + LANE_START_DEADLINE_MS).toISOString(),
      note: "Approved by the owner: waiting to start",
      nextCheckAt: 0,
    });
    if (!next) throw new LaneApprovalError(409, "bad_state", "The transfer changed while it was approved: read it again");
    return next;
  });
  deps.bus.log("warn", "lanes.approved", `Lane transfers of '${strategy.name}' approved by ${by}`, audit);
  return approved;
}
