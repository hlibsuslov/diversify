import { afterEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type SendGroupEstimate } from "@diversify/shared";
import { SEND_READ_MS } from "../src/api/routes-send-group.ts";
import { sendWorld, type SendWorld, type WorldOptions } from "./send-world.ts";

/**
 * How long a send of several assets takes, on a simulated clock: 60 ms per answer of a node, confirmations as measured (send-world.ts). The
 * numbers are in docs/design/send-many.md; `SPEED_LOG=1` prints them.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const seconds = async (w: SendWorld, work: () => Promise<unknown>): Promise<number> => {
  const from = Date.now();
  await work();
  return (Date.now() - from) / 1000;
};
/** The estimate, the answer to the send, and the last confirmation, each from its own start. */
async function measured(o: WorldOptions) {
  const w = await sendWorld(o);
  try {
    let estimate: { status: number; body: SendGroupEstimate } | null = null;
    const items = [...w.node.tokens, NATIVE].map((asset) => ({ asset, amount: "max" }));
    const estimated = await seconds(w, async () => {
      void w
        .inject<SendGroupEstimate>("POST", "/api/withdraw/group/estimate", { walletId: w.wallet.id, to: w.node.recipient, items })
        .then((r) => (estimate = r));
      await w.runUntil(() => estimate !== null);
    });
    const before = w.requests.length;
    let accepted = 0;
    const total = await seconds(w, async () => {
      let sent: Awaited<ReturnType<SendWorld["send"]>> | null = null;
      accepted = await seconds(w, async () => (sent = await w.send()));
      expect(sent!.status, JSON.stringify(sent!.body)).toBe(200);
      const group = await w.finish();
      expect(group.counts).toMatchObject({ confirmed: o.tokens + 1 });
    });
    const out = { estimated, accepted, total, transactions: w.node.sent.length, requests: w.requests.length - before };
    if (process.env.SPEED_LOG) console.log(JSON.stringify({ ...o, ...out, said: estimate!.body.seconds }));
    expect(estimate!.body).toMatchObject({ ready: o.tokens + 1, transactions: out.transactions });
    return out;
  } finally {
    await w.close();
  }
}

describe("a send of many assets", () => {
  it.each([
    ["solana", 1, 7],
    ["solana", 5, 8],
    ["solana", 20, 10],
    ["solana", 60, 20],
    ["bsc", 1, 2.5],
    ["bsc", 5, 4],
    ["bsc", 20, 8],
    ["ethereum", 1, 13],
    ["ethereum", 5, 13],
    ["ethereum", 20, 25],
  ] as const)("%s, %i tokens and the coin: accepted within 2 s, over within %f s", async (chain, tokens, within) => {
    const { estimated, accepted, total } = await measured({ chain, tokens });
    expect(estimated).toBeLessThan(2);
    expect(accepted).toBeLessThan(2);
    expect(total).toBeLessThan(within);
  });

  // The owner's server on 2026-12-29: an endpoint of its own, publicnode that denies both ways to read many accounts, and api.mainnet-beta.
  it.each([
    ["own", 0, 20],
    ["own_spent", 0, 25],
    ["own_spent", 4, 25],
  ] as const)(
    "Solana over the server's nodes, %s (%i lists taken by other work): the refusals of a node are not waited out",
    async (nodes, othersTake, within) => {
      const { estimated, accepted, total } = await measured({ chain: "solana", tokens: 20, nodes, othersTake });
      expect(estimated).toBeLessThan(2);
      expect(accepted).toBeLessThan(2);
      expect(total).toBeLessThan(within);
    },
  );

  it("no node answers: the send and its estimate give up in the time they state, nothing is queued, and the same request works later", async () => {
    const w = await sendWorld({ chain: "solana", tokens: 20, nodes: "none" });
    try {
      let answer: { status: number; body: unknown } | null = null;
      const took = await seconds(w, async () => (answer = await w.send()));
      expect(took).toBeLessThanOrEqual(SEND_READ_MS / 1000 + 0.1);
      expect(answer).toMatchObject({ status: 503, body: { error: "balances_unavailable", message: expect.stringContaining("nothing was sent") } });
      expect(w.app.store.listExecutions({ limit: 100, offset: 0 }).items).toEqual([]);
      // What was still being read when it gave up creates nothing later.
      await w.runUntil(() => false, 60_000);
      expect(w.app.store.listExecutions({ limit: 100, offset: 0 }).items).toEqual([]);
      w.recover();
      await w.runUntil(() => false, 60_000);
      expect((await w.send()).status).toBe(200);
      expect((await w.finish()).state).toBe("done");
    } finally {
      await w.close();
    }
  });
});
