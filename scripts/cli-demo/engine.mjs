// The engine of the demo: the panel's mock data (apps/web/src/dev/mock.ts) behind a loopback port, so that the real command line has
// something to talk to. No chain, no key, no database, nothing real.
import "./clock.mjs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** What a buy goes through in the real engine, by the ms since it began. The panel's mock knows only its beginning and its end. */
const STEPS = [
  ["pending", 0],
  ["quoted", 900],
  ["simulated", 1_700],
  ["signed", 2_300],
  ["submitted", 2_900],
  ["confirmed", 4_300],
];
/** One buy after another, as a strategy's wallet sends them. */
const APART = 1_100;

const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";

const OWNER = {
  kind: "owner",
  scope: "admin",
  permissions: { read: true, control: true, manageStrategies: true, trade: true, transfer: true, withdraw: true, send: true },
  vaultUnlocked: true,
  tradingMode: "paper",
  killSwitch: false,
};
const AGENT = {
  ...OWNER,
  kind: "apikey",
  scope: "read",
  permissions: { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false, send: false },
};

/** Short names, which a table of 90 columns shows whole, and a strategy, off yet, that buys a coin, a stock and gold with each deposit. */
async function setScene(ask) {
  const send = async (method, path, body) => {
    const { status, body: answer } = await ask(`/api${path}`, { method, body: JSON.stringify(body) });
    if (status > 299) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const { body: tokens } = await ask("/api/tokens?chain=ethereum&limit=100");
  const token = (symbol) => tokens.items.find((t) => t.symbol === symbol).address;
  const item = (symbol, weightBps) => ({ token: token(symbol), weightBps });
  const basket = await send("POST", "/baskets", {
    name: "Weekly mix",
    chain: "ethereum",
    items: [item("LINK", 4_000), item("TSLAx", 3_500), item("XAUt", 2_500)],
  });
  const { body: strategies } = await ask("/api/strategies");
  const { state } = strategies.find((s) => s.id === "s_mix");
  await send("PATCH", "/strategies/s_mix", {
    name: "Weekly mix",
    allocation: { mode: "basket", basketId: basket.id },
    schedule: { mode: "per_deposit" },
    percentBps: 10_000,
    enabled: false,
    maxAssetsPerBuy: "all",
    catchUpBps: 0,
    state: { ...state, pot: [], potUsd: 0 },
  });
  await send("PATCH", "/strategies/s_daily", { name: "BNB DeFi" });
  await send("PATCH", "/strategies/s_sol", { name: "Solana majors" });
  await send("PATCH", "/strategies/s_lanes", { name: "Gold and Visa" });
  for (const id of ["s_old", "s_fwd", "s_week"]) {
    await send("PATCH", `/strategies/${id}`, { lifecycle: "archived" });
    await send("DELETE", `/strategies/${id}`);
  }
  const { body: baskets } = await ask("/api/baskets");
  const { items, ...majors } = baskets.find((b) => b.id === "b_sol");
  await send("PUT", "/baskets/b_sol", { ...majors, items: items.slice(0, 3).map((i, n) => ({ ...i, weightBps: [5_000, 3_000, 2_000][n] })) });
}

/** `agentKey`: the bearer that is an agent's API key; anybody else is the owner. */
export async function startEngine({ root, agentKey }) {
  const web = join(root, "apps/web");
  const { createServer: createVite } = await import(pathToFileURL(createRequire(join(web, "package.json")).resolve("vite")).href);
  // What the mock needs of a browser.
  globalThis.window = { location: { search: "?mock=nodes-ok", origin: "http://mock" }, fetch };
  const vite = await createVite({ root: web, server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error" });
  const { installMock } = await vite.ssrLoadModule("/src/dev/mock.ts");
  const { batchHealth, batchProgress } = await vite.ssrLoadModule("@diversify/shared");
  installMock();

  const begun = new Map();
  const streams = new Set();
  const say = (message) => {
    for (const res of streams) res.write(`data: ${JSON.stringify(message)}\n\n`);
  };
  /** The transaction at the step it is at now. */
  const atStep = (e) => {
    const since = begun.get(e.id);
    if (since === undefined) return e;
    const [status, ms] = STEPS.findLast(([, after]) => Date.now() - since >= after) ?? STEPS[0];
    const now = { ...e, status, updatedAt: new Date(since + ms).toISOString() };
    return status === "confirmed" ? { ...now, actualOut: e.expectedOut, feeUsd: 0.31 } : { ...now, actualOut: null, txHash: null, feeUsd: null };
  };
  const events = new window.EventSource("/api/stream");
  events.onmessage = ({ data }) => {
    const { type, execution } = JSON.parse(data);
    if (type !== "execution" || execution.status !== "pending") return;
    const last = Math.max(0, ...begun.values());
    const since = Math.max(Date.now(), last + APART);
    begun.set(execution.id, since);
    for (const [, ms] of STEPS) setTimeout(() => say({ type: "execution", execution: atStep(execution) }), since - Date.now() + ms + 5);
  };

  const ask = async (path, init) => {
    const res = await window.fetch(`http://mock${path}`, init);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  await setScene(ask);
  const traceAt = (trace) => {
    const legs = trace.legs.map((l) => ({ ...l, execution: atStep(l.execution) }));
    return { ...trace, legs, health: batchHealth(legs.map((l) => l.execution)) };
  };
  /** Only what the demo itself starts, each buy at its step: the mock's own history is full of trouble, there to test the panel's warnings. */
  const feedAt = async (feed) => {
    const items = await Promise.all(
      feed.items.map(async (item) => {
        if (item.kind === "deposit") return item;
        if (item.kind !== "batch") return null;
        const { legs } = (await ask(`/api/activity/trace/${item.batch.id}`)).body;
        const now = legs.map((l) => atStep(l.execution));
        if (!now.some((e) => begun.has(e.id))) return null;
        const buys = { total: now.length, confirmed: now.filter((e) => e.status === "confirmed").length };
        const progress = batchProgress({ createdAt: item.batch.createdAt, legs: now, forwards: [] });
        return { ...item, batch: { ...item.batch, buys, health: batchHealth(now), progress } };
      }),
    );
    return { ...feed, items: items.filter((item) => item !== null) };
  };

  /** The mock's analytics and its portfolio are made up apart; here one follows from the other, as in the engine. */
  const analytics = async (query) => {
    const [{ body }, { body: book }, { body: strategies }, { body: baskets }] = await Promise.all(
      [`/api/analytics?${query}`, "/api/portfolio?mode=live", "/api/strategies", "/api/baskets"].map((path) => ask(path)),
    );
    const rows = strategies.flatMap((s) => {
      const held = book.positions.filter((p) => p.strategyId === s.id);
      if (held.length === 0) return [];
      const sum = (of) => held.reduce((n, p) => n + (of(p) ?? 0), 0);
      const [cost, worth] = [sum((p) => p.costUsd), sum((p) => p.valueUsd)];
      const { items } = baskets.find((b) => b.id === s.state.activeBasketId);
      const symbols = new Map(book.assets.flatMap((a) => a.tokens.map((t) => [`${t.chain}:${t.address}`, a.symbol])));
      const holdings = held.map((p) => {
        const target = items.find((i) => i.token === p.address)?.weightBps ?? 0;
        return {
          token: p.address,
          symbol: p.address === "cash" ? "cash" : (symbols.get(`${p.chain}:${p.address}`) ?? null),
          decimals: 18,
          acquired: "1",
          investedUsd: p.costUsd,
          valueUsd: p.valueUsd,
          weightBps: Math.round(((p.valueUsd ?? 0) / worth) * 10_000),
          targetWeightBps: target,
          inBasket: target > 0,
        };
      });
      const pnl = worth - cost;
      return [
        {
          strategyId: s.id,
          name: s.name,
          chain: s.chain,
          buys: held.length,
          investedUsd: cost,
          currentValueUsd: worth,
          pnlUsd: pnl,
          pnlPct: (pnl / cost) * 100,
          feesUsd: 0,
          holdings,
        },
      ];
    });
    return { ...body, strategies: rows };
  };

  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const path = req.url.split("?")[0];
    if (path === "/api/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"type":"state"}\n\n');
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    let answer =
      path === "/api/whoami"
        ? { status: 200, body: req.headers.authorization?.includes(agentKey) ? AGENT : OWNER }
        : await ask(req.url, { method: req.method, ...(body && { body }) });
    if (answer.status === 200 && path.startsWith("/api/activity/trace/")) answer = { status: 200, body: traceAt(answer.body) };
    if (answer.status === 200 && path === "/api/activity/feed") answer = { status: 200, body: await feedAt(answer.body) };
    if (path === "/api/analytics") answer = { status: 200, body: await analytics(req.url.split("?")[1] ?? "") };
    // The panel reads the list only, so the mock has no answer for one strategy.
    const one = req.method === "GET" && /^\/api\/strategies\/(\w+)$/.exec(path);
    if (one) answer = { status: 200, body: (await ask("/api/strategies")).body.find((s) => s.id === one[1]) };
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(answer.body === null ? undefined : JSON.stringify(answer.body));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return {
    port: server.address().port,
    /** 60 USDC arrive at the address of Weekly mix. */
    deposit: () => ask("/api/deposits/simulate", { method: "POST", body: JSON.stringify({ walletId: "w_eth_mix", asset: USDC, amount: "60000000" }) }),
    close: async () => {
      server.closeAllConnections();
      server.close();
      await vite.close();
    },
  };
}
