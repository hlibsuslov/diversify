import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";
import { startFakeRpc } from "./fake-rpc.ts";
import type { RpcHandler } from "./fake-rpc.ts";

export interface StallingRpc {
  url: string;
  /** Methods that were asked for and never answered, in order. */
  held: string[];
  /** Calls the fake RPC behind it answered. */
  calls: { method: string; params: unknown[] }[];
  close(): Promise<void>;
}

/**
 * A node that accepts requests for the `stalled` methods and never answers them, so the client gives up on its own timeout
 * (an overloaded or half-dead RPC). Every other method is passed to a fake RPC serving `handlers`.
 */
export async function startStallingRpc(handlers: Record<string, RpcHandler>, stalled: readonly string[]): Promise<StallingRpc> {
  const fake = await startFakeRpc(handlers);
  const held: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const { method } = JSON.parse(body) as { method: string };
      if (stalled.includes(method)) {
        held.push(method);
        return;
      }
      void fetch(fake.url, { method: "POST", headers: { "content-type": "application/json" }, body })
        .then((answer) => answer.text())
        .then((text) => {
          res.setHeader("content-type", "application/json");
          res.end(text);
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    held,
    calls: fake.calls,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fake.close();
    },
  };
}

/**
 * Runs `work` on a fake clock and moves the clock on until it settles, so viem's 10 s request timeout and its retry delays
 * pass without being waited for. Only setTimeout/clearTimeout are faked: sockets keep running on real time.
 */
export async function onFakeClock<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let settled = false;
    const outcome = work().finally(() => {
      settled = true;
    });
    outcome.catch(() => undefined); // awaited below; no unhandled rejection while the clock moves
    for (let step = 0; step < 240 && !settled; step++) await vi.advanceTimersByTimeAsync(250);
    if (!settled) throw new Error("still running after 60 s of fake time");
    return await outcome;
  } finally {
    vi.useRealTimers();
  }
}
