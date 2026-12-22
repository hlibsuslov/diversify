import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Loop, loopFailed } from "../src/engine/loop.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("Loop", () => {
  it("runs on its timer, and at once when woken", async () => {
    const run = vi.fn();
    const loop = new Loop({ every: 5_000, run, onError: () => undefined });
    loop.start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(run).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    loop.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("never overlaps two runs, and keeps a wake that came during one", async () => {
    let open = 0;
    let most = 0;
    let runs = 0;
    const loop = new Loop({
      every: 5_000,
      onError: () => undefined,
      run: async () => {
        runs++;
        most = Math.max(most, ++open);
        await new Promise((r) => setTimeout(r, 1_000));
        open--;
      },
    });
    loop.start(0);
    await vi.advanceTimersByTimeAsync(500);
    loop.wake();
    loop.wake();
    await vi.advanceTimersByTimeAsync(1_600);
    expect({ runs, most }).toEqual({ runs: 2, most: 1 });
    loop.stop();
  });

  it("is not a busy loop when each run wakes it again", async () => {
    let runs = 0;
    const loop: Loop = new Loop({ every: 5_000, onError: () => undefined, run: () => (runs++, loop.wake()) });
    loop.start(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toBeLessThanOrEqual(21);
    loop.stop();
  });

  it("goes on after a run that threw, even when saying so fails too", async () => {
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((m: string) => void said.push(m));
    const bus = {
      logThrottled: () => {
        throw new Error("database is closed");
      },
    };
    let runs = 0;
    const loop = new Loop({
      every: 1_000,
      onError: loopFailed(bus, "test"),
      run: async () => {
        runs++;
        throw new Error("disk full");
      },
    });
    loop.start(0);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(runs).toBe(3);
    expect(said[0]).toContain("disk full");
    loop.stop();
  });

  it("does nothing when woken while stopped", async () => {
    const run = vi.fn();
    const loop = new Loop({ every: 1_000, run, onError: () => undefined });
    loop.wake();
    loop.start();
    loop.stop();
    loop.wake();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(run).not.toHaveBeenCalled();
  });
});
