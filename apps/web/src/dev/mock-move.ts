/**
 * Dev-only, `?mock=move`: the move of 2026-12-22 as it happened. $5 USDT lands on Solana, half buys AAPLx there, the other half
 * moves to BNB Smart Chain after the owner's approval and buys SPCXB. `move-waits`, `move-flight`, `move-stuck` and `move-back`
 * show the same move waiting for approval, on its way, stopped and refunded; `move-retry`, one that never landed and is sent again.
 */
import type { ActivityMove, BridgeOp, BridgeState, ChainKey, Deposit, MoveStep, Strategy, Token } from "@diversify/shared";

const SOL_USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const BSC_USDT = "0x55d398326f99059ff775485246999027b3197955";
export const AAPLX = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
export const SPCXB = "0x5b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c";
export const MOVE_ID = "br_move";

const SOURCE_TX = "5Kq3sVb9pQmT2xYdHnWcF7rJ4aLzE8gU1oNiR6tBkS9vXyZ3mPqA2dWfG7hJ4kL8nC5bV1xM6zQ9wE3rT2yUiOp";
const DEST_TX = "0x9d4f7a1c3b8e2065f4a9c7d1e8b30f62a5c4d9e7b1f8a3c6d2e5f0a7b4c9d1e8";

/** The day it happened, at its own clock times (UTC), dated today so it reads as "Today". */
const at = (clock: string) => `${new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10)}T${clock}.000Z`;

export type MoveScene = "done" | "waits" | "flight" | "stuck" | "back" | "retry";

export function moveScene(flags: ReadonlySet<string>): MoveScene | null {
  if (flags.has("move-waits")) return "waits";
  if (flags.has("move-flight")) return "flight";
  if (flags.has("move-stuck")) return "stuck";
  if (flags.has("move-back")) return "back";
  if (flags.has("move-retry")) return "retry";
  return flags.has("move") ? "done" : null;
}

const STATE: Record<MoveScene, BridgeState> = {
  done: "DELIVERED",
  waits: "PLANNED",
  flight: "BRIDGE_PENDING",
  stuck: "RECOVERY_REQUIRED",
  back: "DELIVERED",
  retry: "FAILED",
};

export function moveOp(scene: MoveScene, wallets: { source: string; dest: string; recipient: string }): BridgeOp {
  const approved = scene !== "waits";
  const hasTx = scene !== "waits";
  return {
    id: MOVE_ID,
    state: STATE[scene],
    adapter: "relay",
    kind: "lane",
    strategyId: "s_lanes",
    mode: "live",
    sourceChain: "solana",
    destChain: "bsc",
    sourceWalletId: wallets.source,
    destWalletId: wallets.dest,
    recipient: wallets.recipient,
    sourceAsset: SOL_USDT,
    destAsset: BSC_USDT,
    amount: "2500000",
    plan: {
      adapter: "relay",
      speed: "standard",
      minFinalityThreshold: 0,
      maxFee: "0",
      minReceive: "2460000000000000000",
      buy: null,
      maxWaitSec: 3_600,
      lane: {
        provider: "relay",
        strategyId: "s_lanes",
        policyHash: "9f2c41e87ab3d05c",
        quote: {
          requestId: "req_move",
          outAmount: "2474929000000000000",
          minOut: "2460000000000000000",
          expiresAt: Math.floor(Date.now() / 1000) + 600,
          quotedAt: Date.now(),
          raw: null,
        },
      },
    },
    planHash: "plan_br_move_0f3a9c71d2e84b65",
    receivedAmount: scene === "done" ? "2474929000000000000" : scene === "back" ? "2494000" : null,
    sourceTxs: hasTx ? [{ label: "deposit", hash: SOURCE_TX, state: "confirmed" }] : [],
    destTxs: [],
    sourceTxHash: hasTx ? SOURCE_TX : null,
    messageHash: null,
    nonce: null,
    destTxHash: scene === "done" ? DEST_TX : null,
    buyExecutionId: null,
    deadlineAt: null,
    note: scene === "waits" ? "Waits for the owner's approval" : null,
    error:
      scene === "stuck"
        ? "Neither the fill nor a refund showed by the deadline; the deposit is mined, so the money is in transit"
        : scene === "retry"
          ? "The deposit was replaced by another transaction and can never be mined. Nothing was deposited."
          : null,
    ...(scene === "retry" ? { retry: "pending" as const } : {}),
    resumeState: scene === "stuck" ? "BRIDGE_PENDING" : null,
    createdBy: "policy",
    approvedBy: approved ? "owner" : null,
    createdAt: at("09:01:20"),
    updatedAt: at("09:04:50"),
    usualSec: 40,
  };
}

/** The steps and links of a mock operation, read from its state the way the server reads them from the event log and the credits. */
export function mockMoveView(op: BridgeOp, links: { depositIds: string[]; batchIds: string[] }): ActivityMove {
  const clocks: Partial<Record<MoveStep["key"], string>> = {
    approved: "09:03:53",
    signed: "09:03:59",
    sent: "09:04:04",
    arrived: "09:04:26",
    settled: "09:04:45",
  };
  const back = op.id === MOVE_ID && op.state === "DELIVERED" && op.receivedAmount === "2494000";
  const done = op.state === "SETTLED" || op.state === "DELIVERED";
  const reached: MoveStep["key"][] = [];
  if (op.approvedBy && op.approvedBy !== "policy") reached.push("approved");
  if (op.sourceTxHash) reached.push("signed", "sent");
  if (done && !back) reached.push("arrived");
  if (done) reached.push("settled");
  const step = (key: MoveStep["key"]): MoveStep => ({ key, at: op.id === MOVE_ID ? at(clocks[key] ?? "09:19:30") : op.updatedAt });
  if (op.state === "RECOVERY_REQUIRED") reached.push("stopped");
  if (op.state === "FAILED") reached.push("failed");
  return { op, outcome: back ? "returned" : done ? "arrived" : null, steps: reached.map(step), ...links };
}

/** Tokens and the strategy of the scene, in place of the seeded strategy with lanes. */
export function applyMoveScene(db: { tokens: Token[]; strategies: Strategy[]; bridges: BridgeOp[]; deposits: Deposit[] }, scene: MoveScene): void {
  const template = db.tokens.find((t) => t.chain === "solana") ?? db.tokens[0]!;
  const add = (chain: ChainKey, address: string, symbol: string, name: string, decimals: number, price: number) => {
    if (db.tokens.some((t) => t.chain === chain && t.address === address)) return;
    db.tokens.push({ ...template, chain, address, symbol, name, decimals, logoUrl: null, market: template.market && { ...template.market, priceUsd: price } });
  };
  add("solana", AAPLX, "AAPLx", "Apple xStock", 8, 250);
  add("bsc", SPCXB, "SPCXB", "SpaceX bStock", 18, 180);
  add("solana", SOL_USDT, "USDT", "Tether USD", 6, 1);
  add("bsc", BSC_USDT, "USDT", "Tether USD", 18, 1);
  const s = db.strategies.find((x) => x.id === "s_lanes");
  if (!s) return;
  const lane = (chain: ChainKey) => s.lanes.find((l) => l.chain === chain)!;
  Object.assign(s, {
    name: "AAPLx and SPCXB",
    chain: "solana",
    walletId: lane("solana").walletId,
    lanes: [lane("solana"), lane("bsc")],
    state: { ...s.state, pot: [], potUsd: 0, waitingReason: null, lanes: [] },
  });
  db.deposits = db.deposits.filter((d) => d.status !== "pending");
  db.bridges = [moveOp(scene, { source: lane("solana").walletId, dest: lane("bsc").walletId, recipient: lane("bsc").address })];
}
