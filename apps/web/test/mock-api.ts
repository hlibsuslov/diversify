/**
 * Runs the dev mock (src/dev/mock.ts) in Node: a fresh copy per call, with the `?mock=` flags of a first page load.
 * The mock answers through `window.fetch`; its artificial latency runs on fake timers, so a request takes no real time.
 */
import { vi } from "vitest";

export interface MockResponse {
  status: number;
  body: unknown;
}

export type MockCall = (method: string, path: string, body?: unknown) => Promise<MockResponse>;

export async function loadMock(flags: readonly string[] = []): Promise<MockCall> {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("location", new URL(`http://localhost/${flags.length > 0 ? `?mock=${flags.join(",")}` : ""}`));
  // Whatever the mock does not answer itself must never reach the network.
  vi.stubGlobal("fetch", () => Promise.reject(new Error("The mock passed a request on to the network")));
  vi.stubGlobal("EventSource", undefined);
  vi.spyOn(console, "info").mockImplementation(() => {});
  const { installMock } = await import("../src/dev/mock.ts");
  installMock();
  const mockFetch = globalThis.fetch;
  return async (method, path, body) => {
    const pending = mockFetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? null : JSON.stringify(body),
    });
    // The mock waits 140-360 ms before it answers.
    await vi.advanceTimersByTimeAsync(400);
    const res = await pending;
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as unknown) : undefined };
  };
}

export function unloadMock(): void {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
