import { vi } from "vitest";
import { strategyFixture, tokenFixture } from "./helpers.ts";

type Status = "held" | "pending" | "quoted" | "simulated" | "signed" | "submitted" | "confirmed" | "failed" | "skipped" | "cancelled";
const OVER: readonly Status[] = ["confirmed", "failed", "skipped", "cancelled"];
export const STRATEGY = "432329fc-f2be-460b-bb37-bd612ddb3f4d";
const AT = "2026-12-24T00:12:56.520Z";
const END = "2026-12-24T00:13:08.520Z";
const TOKENS: Record<string, [string, number]> = {
  "0x00000000000000000000000000000000000000b2": ["mBTC", 8],
  "0x00000000000000000000000000000000000000c3": ["mETH", 18],
};

export const buy = (over: Record<string, unknown> = {}) => ({
  id: "x1",
  kind: "auto_buy",
  mode: "paper",
  status: "pending",
  chain: "mock",
  walletId: "w1",
  depositId: null,
  strategyId: STRATEGY,
  batchId: "b1" as string | null,
  parentId: null,
  assetIn: "0x00000000000000000000000000000000000000a1",
  assetOut: "0x00000000000000000000000000000000000000b2",
  amountIn: "36000000",
  expectedOut: "37001",
  minOut: "36630",
  actualOut: null as string | null,
  toAddress: null,
  dex: "mock",
  route: "mUSD → mBTC",
  priceImpactBps: 0,
  usdValue: 36,
  txHash: null as string | null,
  feeNative: null,
  feeUsd: null as number | null,
  error: null as string | null,
  attempts: 1,
  createdAt: AT,
  updatedAt: END,
  groupId: null as string | null,
  outMeasured: true,
  ...over,
});
const DEPOSIT = {
  walletId: "w1",
  chain: "mock",
  asset: "native",
  symbol: "mUSD",
  decimals: 6,
  amount: "5000000",
  usdValue: 5,
  txHash: "0x1",
  logIndex: 0,
  blockNumber: "1",
  fromAddress: null,

  status: "confirmed",
  simulated: true,
  detectedAt: AT,
};
type Buy = ReturnType<typeof buy>;

/** An engine of a few buys whose steps a test takes one by one: feed, trace and event stream as the real one answers them. */
export function liveEngine(routes: Record<string, (body: unknown) => { status?: number; body: unknown }> = {}) {
  const batches: { id: string; name: string; buys: Buy[]; wait: { reason: string; until: string | null; token: string | null } | null; deposit?: string }[] =
    [];
  const singles: Buy[] = [];
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const calls: string[] = [];
  const say = (message: unknown) => {
    for (const s of streams) s.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(message)}\n\n`));
  };
  const health = (b: Buy[]) =>
    b.some((x) => !OVER.includes(x.status as Status))
      ? "in_progress"
      : b.every((x) => x.status === "confirmed")
        ? "completed"
        : b.some((x) => x.status === "confirmed")
          ? "partial"
          : b.some((x) => x.status === "failed")
            ? "failed"
            : "stopped";
  const summary = (b: (typeof batches)[number]) => {
    const over = health(b.buys) !== "in_progress";
    const bought = b.buys.filter((x) => x.status === "confirmed").length;
    const left = b.buys.filter((x) => !OVER.includes(x.status as Status)).length;
    return {
      id: b.id,
      createdAt: AT,
      chain: "mock",
      strategyId: STRATEGY,
      strategyName: b.name,
      simulated: false,
      totalUsd: 60,
      health: health(b.buys),
      sources: [],
      tokens: b.buys.map((x) => x.assetOut),
      buys: { total: b.buys.length, confirmed: bought },
      gasTopUp: false,
      delivery: { mode: "hold", address: "0xa", label: null, direct: 0, delivered: 0, inTransit: 0, waiting: 0, failed: 0, cancelled: 0, kept: 0 },
      error: b.buys.find((x) => x.error)?.error ?? null,
      progress: {
        total: b.buys.length,
        bought,
        left,
        notBought: b.buys.length - bought - left,
        startedAt: AT,
        finishedAt: over ? END : null,
        wait: over ? null : (b.wait ?? { reason: "buying", until: null, token: null }),
      },
    };
  };
  /** Set to hold a reading back: what it answers was true when it was asked. */
  let gate: Promise<void> | null = null;
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    calls.push(`${key}${url.search}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const own = routes[key];
    if (own) {
      const r = own(typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
      return json(r.body, r.status);
    }
    if (url.pathname === "/api/stream") {
      let mine: ReadableStreamDefaultController<Uint8Array>;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            mine = c;
            streams.add(c);
            init?.signal?.addEventListener("abort", () => {
              if (streams.delete(c)) c.error(new Error("aborted"));
            });
            c.enqueue(new TextEncoder().encode(`data: {"type":"state"}\n\n`));
          },
          cancel: () => void streams.delete(mine),
        }),
      );
    }
    if (url.pathname === "/api/activity/feed") {
      const items = [
        ...batches.map((b) => ({ kind: "batch", at: AT, batch: summary(b) })),
        ...singles.map((execution) => ({ kind: "execution", at: AT, execution })),
      ].reverse();
      const answer = json({ items, total: items.length });
      await gate;
      return answer;
    }
    const batch =
      url.pathname.startsWith("/api/activity/trace/") && batches.find((b) => [b.id, ...b.buys.map((x) => x.id)].includes(url.pathname.split("/").at(-1)!));
    if (batch)
      return json({
        batch: {
          id: batch.id,
          createdAt: AT,
          chain: "mock",
          strategyId: STRATEGY,
          strategyName: batch.name,
          walletId: "w1",
          walletLabel: "Main",
          walletAddress: "0xa",
          basketId: null,
          basketName: null,
          simulated: false,
          totalUsd: 60,
          plan: { legs: [], gasTopUp: null, cashKeptUsd: 0, feeEstimateUsd: null },
        },
        sources: batch.deposit
          ? [
              {
                id: "c1",
                kind: "deposit",
                at: AT,
                asset: "native",
                amount: "1",
                usdValue: 1,
                deposit: { ...DEPOSIT, id: batch.deposit },
                returnedFrom: null,
                reason: null,
              },
            ]
          : [],
        legs: batch.buys.map((execution) => ({
          execution,
          priceUsd: null,
          delivery: { state: "kept", mode: "hold", address: "0xa", label: null, execution: null, reason: null },
        })),
        health: health(batch.buys),
        timing: null,
      });
    const token = TOKENS[url.pathname.split("/").at(-1)!];
    if (token && url.pathname.startsWith("/api/tokens/"))
      return json({ ...tokenFixture(), chain: "mock", address: url.pathname.split("/").at(-1), symbol: token[0], name: token[0], decimals: token[1] });
    if (url.pathname === `/api/strategies/${STRATEGY}`) return json({ ...strategyFixture(), id: STRATEGY, name: "Weekly mix", chain: "mock" });
    if (url.pathname === "/api/strategies") return json([{ id: STRATEGY, name: "Weekly mix" }]);
    return json({ error: "not_found", message: `no route ${key}` }, 404);
  });
  return {
    fetch: fetchMock as unknown as typeof fetch,
    calls,
    streams,
    say,
    batch: (id: string, buys: Buy[], name = "Weekly mix") => {
      batches.push({ id, name, buys, wait: null });
      for (const execution of buys) say({ type: "execution", execution });
      return batches.at(-1)!;
    },
    single: (b: Buy) => (singles.push(b), say({ type: "execution", execution: b })),
    /** One transaction takes a step, and the stream tells it. */
    step: (id: string, over: Partial<Buy>) => {
      const b = [...singles, ...batches.flatMap((x) => x.buys)].find((x) => x.id === id)!;
      Object.assign(b, over);
      say({ type: "execution", execution: b });
    },
    hold: () => {
      let open!: () => void;
      gate = new Promise((r) => {
        open = r;
      });
      return () => {
        gate = null;
        open();
      };
    },
    drop: () => {
      for (const s of streams) s.close();
      streams.clear();
    },
  };
}
export const bought = { status: "confirmed", actualOut: "37001", txHash: "0xfeed", feeUsd: 0.1 } as const;
