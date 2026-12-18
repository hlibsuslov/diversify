import { describe, expect, it } from "vitest";
import { batchProgress, type ProgressLeg } from "@diversify/shared";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
const START = at(-5);

function leg(p: Partial<ProgressLeg> = {}): ProgressLeg {
  return { kind: "auto_buy", status: "pending", error: null, assetOut: "TOKEN", updatedAt: at(-1), ...p };
}

describe("batchProgress", () => {
  it("counts bought, left and not bought; a gas top-up is not a buy", () => {
    const p = batchProgress(
      {
        createdAt: START,
        legs: [
          leg({ kind: "gas_topup", status: "confirmed", assetOut: "native" }),
          leg({ status: "confirmed", assetOut: "A" }),
          leg({ status: "confirmed", assetOut: "B" }),
          leg({ status: "skipped", assetOut: "C" }),
          leg({ status: "submitted", assetOut: "D" }),
          leg({ assetOut: "E" }),
        ],
      },
      NOW,
    );
    expect(p).toMatchObject({ total: 5, bought: 2, left: 2, notBought: 1, startedAt: START, finishedAt: null });
  });

  it("a sent transaction is what it waits for, before anything else", () => {
    const p = batchProgress({ createdAt: START, legs: [leg({ assetOut: "A" }), leg({ status: "submitted", assetOut: "B" })], killSwitch: true }, NOW);
    expect(p.wait).toEqual({ reason: "confirming", until: null, token: "B" });
  });

  it("a due buy is being bought; a sent transfer is delivering", () => {
    expect(batchProgress({ createdAt: START, legs: [leg({ assetOut: "A", retryAt: at(-1) })] }, NOW).wait?.reason).toBe("buying");
    const fwd = batchProgress(
      { createdAt: START, legs: [leg({ status: "confirmed", assetOut: "A" })], forwards: [leg({ kind: "forward", status: "signed", assetOut: null })] },
      NOW,
    );
    expect(fwd.wait?.reason).toBe("delivering");
    expect(fwd.left).toBe(0);
  });

  it("the emergency stop holds the buys not yet signed", () => {
    expect(batchProgress({ createdAt: START, legs: [leg()], killSwitch: true }, NOW).wait?.reason).toBe("kill_switch");
    expect(batchProgress({ createdAt: START, legs: [leg({ status: "held" })] }, NOW).wait?.reason).toBe("kill_switch");
  });

  it("the emergency stop: a quoted buy still runs to its signature, where the stop parks it (executor tick, sign, broadcast)", () => {
    expect(batchProgress({ createdAt: START, legs: [leg({ status: "quoted" })], killSwitch: true }, NOW).wait?.reason).toBe("buying");
    expect(batchProgress({ createdAt: START, legs: [leg({ status: "simulated" })], killSwitch: true }, NOW).wait?.reason).toBe("buying");
    const parked = leg({ retryAt: at(0.2), error: "Not signed: emergency stop is on" });
    expect(batchProgress({ createdAt: START, legs: [parked] }, NOW).wait?.reason).toBe("kill_switch");
    // Signed but never sent: not on the chain, whatever its status says.
    const unsent = leg({ status: "signed", retryAt: at(0.2), error: "Signed, not sent: emergency stop is on" });
    expect(batchProgress({ createdAt: START, legs: [unsent] }, NOW).wait).toEqual({ reason: "kill_switch", until: at(0.2), token: "TOKEN" });
  });

  it("a due step waits for its wallet while another transaction of the wallet may be on the chain", () => {
    expect(batchProgress({ createdAt: START, legs: [leg()], walletBusy: true }, NOW).wait?.reason).toBe("wallet_busy");
    // Its own transaction on the chain is the batch's own wait.
    expect(batchProgress({ createdAt: START, legs: [leg({ status: "submitted" })], walletBusy: true }, NOW).wait?.reason).toBe("confirming");
  });

  it("nothing due: the step that comes back first, and why it waits", () => {
    const p = batchProgress(
      {
        createdAt: START,
        legs: [
          leg({ assetOut: "A", retryAt: at(4), error: "Timeout (retrying)" }),
          leg({ assetOut: "B", retryAt: at(1), errorCode: "RPC_RATE_LIMITED", error: "Waiting for the network: RPC provider is rate limiting" }),
        ],
      },
      NOW,
    );
    expect(p.wait).toEqual({ reason: "rate_limit", until: at(1), token: "B" });
  });

  it.each([
    [{ notBefore: at(90), error: "Waiting for the US market to open (stock leg): buys from 13:30 UTC" }, "market_closed", at(90)],
    [{ retryAt: at(1), error: "Waiting for the vault to be unlocked: nothing can be signed while it is locked" }, "vault", at(1)],
    [{ retryAt: at(5), error: "Waiting for SOL on the wallet to pay network fees and account rent" }, "gas", at(5)],
    [{ retryAt: at(1), error: "Waiting for the network: fetch failed" }, "network", at(1)],
    [{ retryAt: at(1), error: "Jupiter: 429 Too Many Requests (retrying)" }, "rate_limit", at(1)],
    [{ retryAt: at(1), error: "Transaction expired before inclusion; retrying" }, "retry", at(1)],
  ] as const)("reads the executor's wait %#", (p, reason, until) => {
    expect(batchProgress({ createdAt: START, legs: [leg(p)] }, NOW).wait).toEqual({ reason, until, token: "TOKEN" });
  });

  it("finished: no wait, ended at the last settled transaction", () => {
    const p = batchProgress(
      {
        createdAt: START,
        legs: [leg({ status: "confirmed", updatedAt: at(-3) })],
        forwards: [leg({ kind: "forward", status: "confirmed", updatedAt: at(-2) })],
      },
      NOW,
    );
    expect(p).toMatchObject({ finishedAt: at(-2), wait: null });
  });

  it("finished with a thin token cut to its depth: waits for the next slice, until it is due", () => {
    const legs = [leg({ status: "confirmed", assetOut: "THIN" })];
    expect(batchProgress({ createdAt: START, legs, slice: { token: "THIN", until: at(25) } }, NOW).wait).toEqual({
      reason: "liquidity_slice",
      until: at(25),
      token: "THIN",
    });
    expect(batchProgress({ createdAt: START, legs, slice: { token: "THIN", until: at(-1) } }, NOW).wait).toBeNull();
  });
});
