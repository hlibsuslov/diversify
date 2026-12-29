import { describe, expect, it } from "vitest";
import type { AssetReadiness, Execution } from "@diversify/shared";
import { canRetry, transferOutcome, transferPhase } from "../src/features/wallets/send-model.ts";
import { feeNeed } from "../src/features/strategies/network-fees.tsx";
import { basketStatus, nextBuyShape, readinessGroups } from "../src/features/strategies/overview-model.ts";

type Tracked = Pick<Execution, "status" | "fundsStatus" | "phase" | "transactionSubmitted"> & Partial<Pick<Execution, "error">>;
const ex = (status: Execution["status"], more: Partial<Tracked> = {}): Tracked => ({ status, fundsStatus: null, ...more });

describe("transfer phases", () => {
  it("names each stage of a transfer the way the owner needs it", () => {
    expect(transferPhase(ex("pending"))).toBe("queued");
    expect(transferPhase(ex("held"))).toBe("queued");
    expect(transferPhase(ex("signed"))).toBe("submitted");
    expect(transferPhase(ex("submitted"))).toBe("awaiting");
    expect(transferPhase(ex("quoted", { phase: "CONFIRMING" }))).toBe("awaiting");
    expect(transferPhase(ex("confirmed"))).toBe("confirmed");
  });

  it("tells a transfer that never left the wallet from one whose fate is not settled", () => {
    expect(transferPhase(ex("failed", { fundsStatus: "NOT_SENT" }))).toBe("not_sent");
    expect(transferPhase(ex("failed", { transactionSubmitted: false }))).toBe("not_sent");
    expect(transferPhase(ex("failed", { fundsStatus: "UNVERIFIED" }))).toBe("unknown");
    // The chain has proven it: refused, or never landed. Nothing is being checked any more.
    expect(transferPhase(ex("failed", { fundsStatus: "UNVERIFIED", error: "On-chain failure (transfer): execution reverted" }))).toBe("failed");
    expect(transferPhase(ex("failed", { fundsStatus: "UNVERIFIED", error: "Transaction expired before inclusion (max attempts reached)" }))).toBe("failed");
    expect(transferPhase(ex("failed", { fundsStatus: "IN_FLIGHT" }))).toBe("unknown");
    expect(transferPhase(ex("failed"))).toBe("failed");
    // The chain confirmed it even though the record ended otherwise: it arrived.
    expect(transferPhase(ex("failed", { fundsStatus: "TRANSFERRED" }))).toBe("confirmed");
  });

  it("offers a retry only where nothing can have left the wallet", () => {
    expect(canRetry(ex("failed", { fundsStatus: "NOT_SENT" }))).toBe(true);
    expect(canRetry(ex("failed", { fundsStatus: "UNVERIFIED" }))).toBe(false);
    expect(canRetry(ex("failed"))).toBe(false);
    expect(canRetry(ex("cancelled", { fundsStatus: "NOT_SENT" }))).toBe(false);
  });
});

describe("transfer outcome", () => {
  it("is confirmed only when every asset is", () => {
    expect(transferOutcome(["confirmed", "confirmed"])).toBe("confirmed");
    expect(transferOutcome(["confirmed", "awaiting"])).toBe("awaiting");
  });

  it("follows the earliest stage while anything is still moving", () => {
    expect(transferOutcome(["queued", "awaiting"])).toBe("queued");
    expect(transferOutcome(["submitted", "confirmed"])).toBe("submitted");
  });

  it("puts an unsettled transaction above everything else", () => {
    expect(transferOutcome(["confirmed", "unknown"])).toBe("unknown");
    expect(transferOutcome(["queued", "unknown"])).toBe("unknown");
  });

  it("says partly done when some arrived and the rest ended without arriving", () => {
    expect(transferOutcome(["confirmed", "not_sent"])).toBe("partial");
    expect(transferOutcome(["confirmed", "failed"])).toBe("partial");
  });

  it("counts assets that never got queued as not sent, so a done transfer of the rest is only partial", () => {
    expect(transferOutcome(["confirmed"], 1)).toBe("partial");
    expect(transferOutcome(["awaiting"], 1)).toBe("awaiting");
    expect(transferOutcome([], 2)).toBe("not_sent");
  });

  it("is failed or not sent when nothing arrived", () => {
    expect(transferOutcome(["not_sent", "not_sent"])).toBe("not_sent");
    expect(transferOutcome(["not_sent", "failed"])).toBe("failed");
  });
});

describe("network fees of a deposit address", () => {
  it("adds the fee reserve and one account per token on Solana, two when forwarding", () => {
    const need = feeNeed("solana", { native: "40300000", reserve: "0" }, 20, false);
    expect(need.parts).toEqual([
      { key: "fees", amount: 5_000_000n },
      { key: "accounts", amount: 60_000_000n },
    ]);
    expect(need.need).toBe(65_000_000n);
    expect(need.short).toBe(24_700_000n);
    expect(feeNeed("solana", { native: "0", reserve: "0" }, 20, true).need).toBe(125_000_000n);
  });

  it("uses the chain's reserve elsewhere, and nothing is missing when there is enough", () => {
    const need = feeNeed("ethereum", { native: "5000", reserve: "3000" }, 5, true);
    expect(need.parts).toEqual([{ key: "reserve", amount: 3000n }]);
    expect(need.short).toBe(0n);
  });
});

describe("next buy shape", () => {
  const row = (token: string, nextShareBps: number) => ({ token, symbol: token, nextShareBps });

  it("says one share when every token gets the same", () => {
    const rows = Array.from({ length: 20 }, (_, i) => row(`T${i}`, 500));
    expect(nextBuyShape(rows)).toMatchObject({ equalBps: 500 });
    // Rounding by the engine (333/333/334) still reads as equal.
    expect(nextBuyShape([row("A", 3333), row("B", 3333), row("C", 3334)]).equalBps).toBe(3333);
  });

  it("equal shares of a batch that keeps a part for later are said as they are, not as if they were all of it", () => {
    expect(nextBuyShape([row("A", 2000), row("B", 2000), row("C", 0)]).equalBps).toBe(2000);
  });

  it("lists the tokens bought, largest share first, and leaves out those not bought", () => {
    const shape = nextBuyShape([row("A", 2000), row("B", 0), row("C", 8000)]);
    expect(shape.bought.map((r) => r.token)).toEqual(["C", "A"]);
    expect(shape.equalBps).toBeNull();
  });
});

describe("basket readiness", () => {
  const asset = (state: AssetReadiness["state"]) => ({ state }) as AssetReadiness;

  it("counts tokens per reason, ready first", () => {
    const r = { assets: [asset("accumulating"), asset("ready"), asset("awaiting_session"), asset("ready")] };
    expect(readinessGroups(r)).toEqual([
      { state: "ready", count: 2 },
      { state: "accumulating", count: 1 },
      { state: "awaiting_session", count: 1 },
    ]);
  });

  it("is ready only when every token is, else the reason most tokens wait for, a problem winning a tie", () => {
    expect(basketStatus({ assets: [asset("ready"), asset("ready")] })).toBe("ready");
    expect(basketStatus({ assets: [asset("accumulating"), asset("accumulating"), asset("no_route")] })).toBe("accumulating");
    expect(basketStatus({ assets: [asset("accumulating"), asset("no_route")] })).toBe("no_route");
    expect(basketStatus({ assets: [] })).toBeNull();
  });
});
