import { vi } from "vitest";

/**
 * A simulated clock that runs ahead to the next timer whenever the test is idle: the engine's pacing, back-offs and retry delays take
 * no real time, in the same order and as long on the clock they read. Sockets and native work (hashing, WebCrypto) stay on real time,
 * so it is only for networks faked in memory.
 */
export function fastClock(options: { now?: number } = {}): void {
  vi.useFakeTimers({ ...options, toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setTimerTickMode("nextTimerAsync");
}
