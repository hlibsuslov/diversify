import { describe, expect, it } from "vitest";
import { batchTiming, medianTiming, STEP_TIMING_KEYS, type StepTiming } from "@diversify/shared";
import { StepClock } from "../src/engine/step-timing.ts";

const T0 = Date.parse("2026-12-19T12:00:00.000Z");

function clockAt() {
  let now = T0;
  const clock = new StepClock(() => now);
  const set = (ms: number) => {
    now = T0 + ms;
  };
  return { clock, set };
}

const row = (p: Partial<{ id: string; walletId: string; createdAt: string; nextAttemptAt: number }> = {}) => ({
  id: "buy-1",
  walletId: "w1",
  createdAt: new Date(T0).toISOString(),
  nextAttemptAt: 0,
  ...p,
});

const timing = (p: Partial<StepTiming>): StepTiming => ({ ...(Object.fromEntries(STEP_TIMING_KEYS.map((k) => [k, 0])) as StepTiming), ...p });

describe("StepClock", () => {
  it("splits a buy's time into its phases, the loop's ticks and a retry's pause, which add up to the total", () => {
    const { clock, set } = clockAt();
    // Step 1 (begin): quote 4.2 s of which 2.1 s Jupiter pacing, simulation fails.
    set(100);
    clock.start(row());
    clock.add("buy-1", "quote", 4_200);
    clock.add("buy-1", "pacing", 2_100);
    clock.add("buy-1", "simulate", 300);
    set(4_700);
    clock.stop(row());
    // Retried 5 s later; the loop picks it up 1 s after it is due.
    set(10_700);
    clock.start(row({ nextAttemptAt: T0 + 9_700 }));
    clock.add("buy-1", "quote", 2_000);
    clock.add("buy-1", "simulate", 200);
    clock.add("buy-1", "sign", 50);
    clock.add("buy-1", "send", 250);
    set(13_300);
    clock.stop(row());
    // Two polls 1.5 s apart, each asking the chain for 0.2 s; the second sees it confirmed.
    set(14_800);
    clock.start(row());
    clock.add("buy-1", "confirm", 200);
    set(15_000);
    clock.stop(row());
    set(16_500);
    clock.start(row());
    clock.add("buy-1", "confirm", 200);
    set(16_800);
    clock.stop(row());

    const t = clock.finish("buy-1");
    expect(t).toEqual({
      handoff: 0, // the wallet was not seen before: nothing to measure from
      quote: 6_200,
      pacing: 2_100,
      rpcWait: 0,
      simulate: 500,
      sign: 50,
      send: 250,
      confirm: 400,
      tick: 1_000 + 1_500 + 1_500,
      retry: 5_000,
      other: 16_700 - (6_200 + 500 + 50 + 250 + 400 + 4_000 + 5_000),
      total: 16_700,
    });
    expect(clock.finish("buy-1")).toBeNull();
  });

  it("measures the handoff from when the wallet's previous step ended", () => {
    const { clock, set } = clockAt();
    set(0);
    clock.start(row({ id: "a" }));
    set(8_000);
    clock.stop(row({ id: "a" }));
    clock.finish("a");
    set(8_050);
    clock.start(row({ id: "b" }));
    set(9_000);
    clock.stop(row({ id: "b" }));
    expect(clock.finish("b")?.handoff).toBe(50);
  });

  it("ignores time added for an execution it never saw start", () => {
    const { clock } = clockAt();
    clock.add("nobody", "quote", 1_000);
    expect(clock.finish("nobody")).toBeNull();
  });
});

describe("batchTiming", () => {
  it("takes the median of each field, buys and forwards apart", () => {
    const b = batchTiming([
      { kind: "auto_buy", timing: timing({ quote: 4_000, total: 10_000 }) },
      { kind: "auto_buy", timing: timing({ quote: 2_000, total: 30_000 }) },
      { kind: "auto_buy", timing: timing({ quote: 9_000, total: 12_000 }) },
      { kind: "forward", timing: timing({ send: 300, total: 4_000 }) },
      { kind: "withdraw", timing: timing({ total: 99_000 }) },
    ]);
    expect(b).toMatchObject({ buys: 3, forwards: 1, buy: { quote: 4_000, total: 12_000 }, forward: { send: 300, total: 4_000 } });
  });

  it("averages the two middle values of an even count, and is null with nothing measured", () => {
    expect(medianTiming([timing({ total: 1_000 }), timing({ total: 2_001 })])?.total).toBe(1_501);
    expect(batchTiming([])).toBeNull();
    expect(batchTiming([{ kind: "auto_buy", timing: timing({}) }])?.forward).toBeNull();
  });
});
