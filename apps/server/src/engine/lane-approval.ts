import { laneSwitchOff } from "@diversify/shared";
import { verifyRelayQuote } from "../chains/relay/checks.ts";
import type { Config } from "../config.ts";
import { getBridgeOp, insertLaneApproval, policyHashOf, transitionBridgeOp, type BridgeOpRow } from "../db/bridge-store.ts";
import type { Store } from "../db/store.ts";
import { LANE_START_DEADLINE_MS } from "./bridge.ts";
import { LANE_QUOTE_MAX_AGE_MS, relayMoveOf } from "./bridge-relay.ts";
import { lanesHashNow } from "./lanes.ts";
import type { EventBus } from "../db/events.ts";
import { gasUsdOf, originGas, type OriginGasDeps } from "./lane-gas.ts";
import { laneCapRefusal } from "./lane-funder.ts";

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
  chains: OriginGasDeps["chains"];
  prices: OriginGasDeps["prices"];
  now?: () => number;
}

/** What the approval is bound to, read at the moment it is written: the switches, the strategy, its lanes and the policy. */
function current(store: Store, config: LaneApprovalDeps["config"], strategyId: string) {
  const settings = store.getSettings();
  const cc = settings.crossChain;
  // An approval needs no key: the vault is the stepper's to check, before the signature.
  const off = laneSwitchOff(settings, { paper: false, allowLive: config.allowLive, vaultUnlocked: true });
  if (off === "crossChain" || off === "autoLanes")
    throw new LaneApprovalError(409, "cross_chain_disabled", "Moves between chains are off in Settings › Cross-chain");
  if (off === "killSwitch") throw new LaneApprovalError(409, "kill_switch", "The emergency stop is on");
  if (off === "live") throw new LaneApprovalError(409, "not_live", "Live trading is off: turn it on first");
  const strategy = store.getStrategy(strategyId);
  if (!strategy || strategy.lifecycle !== "active") throw new LaneApprovalError(409, "strategy_inactive", "The strategy is not active");
  if (!strategy.laneTransfers) throw new LaneApprovalError(409, "lane_transfers_off", "Moves between chains are off for this strategy");
  return { cc, strategy, lanesHash: lanesHashNow(store, strategy), policyHash: policyHashOf(cc, "live") };
}

/**
 * The owner approves a strategy's proposed lane transfer (ADR 0005): the first live one, or the first after its policy or its lanes
 * changed. The caller has checked that this is the owner's session; nothing here is reachable by an API key.
 *
 * Everything that decides whether money may move is read again: both switches, the emergency stop, live trading, the strategy (active,
 * its own switch on), the policy and the lanes the proposal was made under, and the stored quote (verifyRelayQuote). The owner approves
 * an exact quote, so only a fresh one can be approved: a stale one records nothing and ends the proposal with nothing sent (its money
 * is owed again, and the funder proposes afresh). Then ONE transaction reads the switches, the hashes and the caps again (the quote
 * check awaited the network), records the approval and approves the transfer with the usual start deadline; the stepper re-checks it
 * all before every signature. A changed policy or set of lanes ends the proposal (its money is owed again).
 */
export async function approveLaneProposal(deps: LaneApprovalDeps, id: string, planHash: string, by: string, ip: string | null): Promise<BridgeOpRow> {
  const { store } = deps;
  const clock = deps.now ?? Date.now;
  const op = getBridgeOp(store, id);
  if (!op) throw new LaneApprovalError(404, "not_found", "Bridge operation not found");
  const lane = op.plan.lane;
  if (op.kind !== "lane" || op.mode !== "live" || !op.strategyId || !lane) throw new LaneApprovalError(400, "not_lane", "This is not a live lane transfer");
  if (op.state !== "PLANNED") throw new LaneApprovalError(409, "bad_state", `The transfer is ${op.state}; only a proposal waiting for you can be approved`);
  if (op.planHash !== planHash) throw new LaneApprovalError(409, "plan_changed", "The plan hash is not this transfer's: read it again before approving");
  const strategyId = op.strategyId;

  /** Ends the proposal with nothing sent (its credits are released by the transition) and says why, audited. */
  const end = (type: string, error: string, message: string, extra: Record<string, unknown> = {}) => {
    transitionBridgeOp(store, id, ["PLANNED"], { state: "FAILED", error, note: null });
    deps.bus.log("warn", type, message, { operationId: id, strategyId, by, ip, ...extra });
  };
  const changed = () => {
    // Approving numbers made under another policy would approve the new one blind: the proposal ends, the funder proposes again.
    end(
      "lanes.proposal_changed",
      "The limits or the strategy's chains changed since it was proposed; nothing was sent",
      `Lane proposal ${id} ended: the policy or the lanes changed before it was approved`,
    );
    return new LaneApprovalError(409, "policy_changed", "The limits or the strategy's chains changed since this was proposed: a new proposal follows");
  };

  const before = current(store, deps.config, strategyId);
  if (lane.lanesHash !== before.lanesHash || lane.policyHash !== before.policyHash) throw changed();

  const stale = () => clock() - lane.quote.quotedAt > LANE_QUOTE_MAX_AGE_MS || clock() / 1000 >= lane.quote.expiresAt - SEND_MARGIN_SEC;
  let expired = stale();
  if (!expired) {
    const source = store.getWallet(op.sourceWalletId);
    const dest = store.getWallet(op.destWalletId);
    if (!source || !dest) throw new LaneApprovalError(409, "quote_refused", "A wallet of this transfer is gone");
    // The owner approves a cost within the limit, network fee included, as the funder and the signer count it.
    const gas = await originGas(deps, op.sourceChain, op.sourceAsset, { fresh: true });
    if (gas === null) throw new LaneApprovalError(503, "fee_unknown", "The network fee can't be read right now: try again in a minute");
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
      maxFeePct: before.cc.maxBridgeFeePct,
      ownGasUsd: gasUsdOf(gas, lane.quote.raw),
      coinUsd: gas.coinUsd,
      now: Math.floor(clock() / 1000),
    });
    if (!verdict.ok && verdict.code !== "expired") {
      // Nobody can approve it any more: it ends unsent now (its money owed again) rather than waiting 24 h; a fresh one follows.
      end(
        "lanes.proposal_refused",
        `Relay's quote no longer passes (${verdict.reason}); nothing was sent. A new proposal follows`,
        `Lane proposal ${id} ended: its quote no longer passes`,
        {
          reason: verdict.code,
        },
      );
      throw new LaneApprovalError(409, "quote_refused", `Relay's quote no longer passes: ${verdict.reason}. A new proposal with a fresh quote follows`);
    }
    // Reading the fee and checking the quote took time: it may have gone stale meanwhile.
    expired = !verdict.ok || stale();
  }
  if (expired) {
    // The owner approves an exact quote: a stale one is approved by nobody. Nothing is recorded; the next round proposes a fresh one.
    end(
      "lanes.proposal_expired",
      "Its quote expired before it was approved; nothing was sent. A new proposal follows with a fresh quote",
      `Lane proposal ${id} ended: its quote expired before the owner approved it`,
      { reason: "quote_expired", quotedAt: new Date(lane.quote.quotedAt).toISOString() },
    );
    throw new LaneApprovalError(409, "quote_expired", "Its quote expired: a new proposal with a fresh quote follows");
  }

  const now = clock();
  const approvedAt = new Date(now).toISOString();
  const outcome = store.transaction(() => {
    // Read again after the quote check's await: a switch, the limits or a lane may have changed meanwhile.
    const at = current(store, deps.config, strategyId);
    if (lane.lanesHash !== at.lanesHash || lane.policyHash !== at.policyHash) return { changed: true as const };
    const over = laneCapRefusal(store, at.cc, op.usdValue ?? 0, now);
    if (over) throw new LaneApprovalError(409, "over_limit", `Not now: ${over}. Approve it again when less is in transit`);
    insertLaneApproval(store, { strategyId, lanesHash: at.lanesHash, policyHash: at.policyHash, opId: id, approvedBy: by, approvedAt });
    const next = transitionBridgeOp(store, id, ["PLANNED"], {
      state: "APPROVED",
      approvedBy: by,
      approvedAt,
      deadlineAt: new Date(now + LANE_START_DEADLINE_MS).toISOString(),
      note: "Approved by the owner: waiting to start",
      nextCheckAt: 0,
    });
    if (!next) throw new LaneApprovalError(409, "bad_state", "The transfer changed while it was approved: read it again");
    return { changed: false as const, next, strategy: at.strategy, lanesHash: at.lanesHash, policyHash: at.policyHash };
  });
  if (outcome.changed) throw changed();
  deps.bus.log("warn", "lanes.approved", `Lane transfers of '${outcome.strategy.name}' approved by ${by}`, {
    by,
    ip,
    strategyId,
    operationId: id,
    lanesHash: outcome.lanesHash,
    policyHash: outcome.policyHash,
    quotedAt: new Date(lane.quote.quotedAt).toISOString(),
  });
  return outcome.next;
}
