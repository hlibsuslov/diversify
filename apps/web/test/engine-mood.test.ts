import type { BridgeOp } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EngineView, engineMood } from "../src/features/live/engine-mood";
import { engineNews, forgetNews, heardDeposit, heardMove, heardStep, react, reacted, STEP_FRESH_MS, stepsOver } from "../src/features/live/engine-news";

const calm: EngineView = { lost: false, stopped: false, locked: false, reaction: null, needsYou: false, step: null, waits: false };
const mood = (view: Partial<EngineView>) => engineMood({ ...calm, ...view }).mood;

describe("the mascot in the top bar", () => {
  it("rests while nothing goes on", () => {
    expect(engineMood(calm)).toEqual({ mood: "rest", says: null });
  });
  it("shows what matters most", () => {
    const all: EngineView = { lost: true, stopped: true, locked: true, reaction: "glad", needsYou: true, step: "sign", waits: true };
    expect(mood(all)).toBe("away");
    expect(mood({ ...all, lost: false })).toBe("alarm");
    expect(mood({ ...all, lost: false, stopped: false })).toBe("sleep");
    expect(mood({ reaction: "glad", needsYou: true, step: "sign", waits: true })).toBe("glad");
    expect(mood({ needsYou: true, step: "sign", waits: true })).toBe("login");
    expect(mood({ step: "sign", waits: true })).toBe("sign");
    expect(mood({ waits: true })).toBe("wait");
  });
  it("asks for the owner with a picture, never with a wave", () => {
    expect(engineMood({ ...calm, needsYou: true })).toEqual({ mood: "login", says: "live.moveNeedsYou", still: true });
  });
  it("has words for every state that stays", () => {
    for (const view of [{ lost: true }, { stopped: true }, { locked: true }, { needsYou: true }, { step: "look" as const }, { waits: true }])
      expect(engineMood({ ...calm, ...view }).says).not.toBeNull();
  });
});

describe("what was heard from the engine", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    forgetNews();
    reacted();
    vi.useRealTimers();
  });
  it("keeps the step heard of last, until its transaction is over", () => {
    heardStep({ id: "a", status: "submitted" });
    heardStep({ id: "b", status: "quoted" });
    expect(engineNews().step).toBe("check");
    heardStep({ id: "b", status: "confirmed" });
    expect(engineNews().step).toBe("confirm");
    heardStep({ id: "a", status: "failed" });
    expect(engineNews().step).toBeNull();
  });
  it("does not work on what only waits", () => {
    heardStep({ id: "a", status: "pending", phase: "WAITING_FOR_GAS" });
    expect(engineNews().step).toBeNull();
    // A stock before its market opens: pending again, with the reason.
    heardStep({ id: "b", status: "pending", phase: "VALIDATING", error: "The US market is closed" });
    expect(engineNews().step).toBeNull();
  });
  it("lets a step go that nothing more is heard of", () => {
    heardStep({ id: "a", status: "submitted" });
    vi.advanceTimersByTime(STEP_FRESH_MS - 1);
    expect(engineNews().step).toBe("confirm");
    vi.advanceTimersByTime(1);
    expect(engineNews().step).toBeNull();
  });
  it("stays at a batch's last step until what came of it is told", () => {
    heardStep({ id: "a", status: "submitted", batchId: "b1" });
    heardStep({ id: "a", status: "confirmed", batchId: "b1" });
    expect(engineNews().step).toBe("confirm");
    heardStep({ id: "t", status: "submitted", parentId: "a" });
    heardStep({ id: "t", status: "failed", parentId: "a" });
    expect(engineNews().step).toBe("confirm");
    stepsOver();
    expect(engineNews().step).toBeNull();
  });
  it("does not end the step of another transaction with a batch, nor hold one that was cancelled or is never told", () => {
    heardStep({ id: "a", status: "confirmed", batchId: "b1" });
    heardStep({ id: "b", status: "quoted", batchId: "b2" });
    stepsOver();
    expect(engineNews().step).toBe("check");
    heardStep({ id: "b", status: "cancelled", batchId: "b2" });
    expect(engineNews().step).toBeNull();
    heardStep({ id: "c", status: "submitted", batchId: "b3" });
    heardStep({ id: "c", status: "confirmed", batchId: "b3" });
    vi.advanceTimersByTime(STEP_FRESH_MS);
    expect(engineNews().step).toBeNull();
  });
  it("does not mourn a signed transfer that may have arrived, but one the network refused", () => {
    const sent = { id: "a", status: "failed", fundsStatus: "UNVERIFIED" } as const;
    heardStep({ ...sent, error: "Transaction looks expired, but no node can prove that it never landed" });
    expect(engineNews().reaction).toBeNull();
    heardStep({ ...sent, error: "On-chain failure (transfer): execution reverted" });
    expect(engineNews().reaction?.mood).toBe("sad");
  });
  it("leaves no failure for the screen after the next sign-in, but keeps its greeting", () => {
    react("sad");
    forgetNews();
    expect(engineNews().reaction).toBeNull();
    react("hello");
    forgetNews();
    expect(engineNews().reaction?.mood).toBe("hello");
  });
  it("does not paint good news over bad while that is shown", () => {
    react("sad");
    react("glad");
    expect(engineNews().reaction?.mood).toBe("sad");
    react("partial");
    react("resume");
    expect(engineNews().reaction?.mood).toBe("partial");
    reacted();
    react("glad");
    expect(engineNews().reaction?.mood).toBe("glad");
  });
  it("reacts to how a transaction of its own ended; a buy of a batch leaves that to the batch", () => {
    heardStep({ id: "a", status: "confirmed", batchId: "b1" });
    heardStep({ id: "c", status: "failed", parentId: "a" });
    expect(engineNews().reaction).toBeNull();
    heardStep({ id: "d", status: "confirmed" });
    expect(engineNews().reaction?.mood).toBe("glad");
    expect(engineNews().step).toBeNull();
    heardStep({ id: "e", status: "failed" });
    expect(engineNews().reaction?.mood).toBe("sad");
  });
  it("reacts to a deposit once it counts, and not to money that comes from the strategy's other chain", () => {
    heardDeposit({ walletId: "w1", status: "pending" });
    heardDeposit({ walletId: "w1", status: "confirmed", lane: { moveId: "x" } });
    expect(engineNews().reaction).toBeNull();
    expect(engineNews().deposit).toBeNull();
    heardDeposit({ walletId: "w1", status: "confirmed" });
    expect(engineNews().deposit).toEqual({ walletId: "w1" });
    expect(engineNews().reaction?.mood).toBe("resume");
  });
  it("reacts to a move that is over, not to one that waits or is a simulation", () => {
    const op = { mode: "live", state: "FAILED", approvedBy: "owner", error: "The deposit reverted" } as BridgeOp;
    heardMove({ ...op, mode: "paper" });
    heardMove({ ...op, state: "PLANNED" });
    heardMove({ ...op, state: "RECOVERY_REQUIRED" });
    expect(engineNews().reaction).toBeNull();
    heardMove(op);
    expect(engineNews().reaction?.mood).toBe("sad");
  });
  it("keeps a reaction for the next screen that can show it", () => {
    react("hello");
    forgetNews();
    expect(engineNews().reaction?.mood).toBe("hello");
    reacted();
    expect(engineNews().reaction).toBeNull();
  });
});
