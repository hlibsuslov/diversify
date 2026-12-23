/**
 * The scenarios of docs/design/refactoring.md. Each uses the HTTP API, the simulator chain and the clock, and nothing of the engine's own:
 * code that moves inside the engine never breaks one. `rig.reached` states what the scenario got to, so that it can't silently stop testing.
 */
import { lanes } from "./lanes.mjs";
import { COLD, E18, NATIVE, PASSWORD } from "./rig.mjs";
import { hooks, note, onNext, record, when } from "./world.mjs";

const all = (list, value) => list.length > 0 && list.every((x) => x === value);
const has = (list, value, times = 1) => list.filter((x) => x === value).length >= times;
const forward = (delivery) => ({ destination: { mode: "forward", address: COLD, delivery } });

/** 1. A deposit is planned as a batch, bought and confirmed; a share of it stays in cash, and coin on the wallet buys nothing. */
async function deposit(rig) {
  await rig.boot();
  const w = await rig.wallet();
  await rig.strategy(
    w,
    [
      [rig.btc, 50],
      [rig.eth, 25],
      [rig.doge, 15],
      ["cash", 10],
    ],
    { percentBps: 8_000 },
  );
  rig.pay(w, 300);
  await rig.minutes(3);
  const done = await rig.outcome();
  rig.reached("three tokens bought", done.length === 3 && all(done, "auto_buy confirmed"), done);
  await rig.post("deposits/simulate", { walletId: w.id, asset: rig.usd, amount: "50000000" });
  await rig.minutes(3);
  rig.reached("a second batch", (await rig.trades()).length > 3);
}

/** 2. A pot under its minimum waits and says so, and buys once the deposits add up. */
async function savings(rig) {
  await rig.boot();
  const w = await rig.wallet();
  const s = await rig.strategy(
    w,
    [
      [rig.btc, 60],
      [rig.eth, 40],
    ],
    { minBatchUsd: 50, maxAssetsPerBuy: "auto" },
  );
  for (let i = 0; i < 2; i++) {
    rig.pay(w, 20);
    await rig.minutes(2);
  }
  const waiting = await rig.get(`strategies/${s.id}`);
  rig.reached("waits under the minimum", (await rig.trades()).length === 0 && waiting.state.waitingReason, waiting.state.waitingReason);
  rig.pay(w, 20);
  await rig.minutes(3);
  const done = await rig.outcome();
  rig.reached("bought once it adds up", all(done, "auto_buy confirmed"), done);
  // A pot worth less than its own network fee never moves.
  rig.pay(w, 0.02);
  await rig.minutes(3);
}

/** 3. The daily caps: of everything, of one strategy and of API keys, each met by two buys at once. */
async function caps(rig) {
  await rig.boot();
  const wallets = [];
  for (const label of ["A", "B", "C"]) wallets.push(await rig.wallet(label));
  const [a, b, c] = wallets;
  await rig.patch("settings", { globalDailyCapUsd: 150 });
  const first = await rig.strategy(a, [[rig.btc, 100]], { name: "A" });
  await rig.strategy(b, [[rig.eth, 100]], { name: "B" });
  await rig.strategy(
    c,
    [
      [rig.btc, 50],
      [rig.doge, 50],
    ],
    { name: "C", dailyCapUsd: 30, maxTradeUsd: 25 },
  );
  for (const w of wallets) rig.pay(w, 100);
  await rig.minutes(4);
  const spent = (await rig.trades()).filter((e) => e.status === "confirmed").reduce((sum, e) => sum + (e.usdValue ?? 0), 0);
  rig.reached("the cap of everything holds", spent > 100 && spent <= 150.5, spent);
  const waits = await rig.get(`strategies/${first.id}`);
  rig.facts.waits = waits.state.waitingReason;

  // API keys have a cap of their own: two orders at once, of which one fits.
  await rig.patch("settings", { globalDailyCapUsd: null });
  await rig.patch("settings/key-buys", { dailyUsd: 50, password: PASSWORD });
  const { secret } = await rig.post("api-keys", { name: "agent", scope: "admin" });
  const d = await rig.wallet("D");
  const e = await rig.wallet("E");
  rig.pay(d, 100);
  rig.pay(e, 100);
  await rig.minutes(1);
  const order = (w) =>
    rig.start("POST", "trade/execute", { walletId: w.id, assetIn: rig.usd, assetOut: rig.btc, amountIn: "40000000", confirm: true }, { key: secret });
  const pair = [order(d), order(e)];
  await Promise.all(pair);
  const answers = record.api.filter((x) => x.call === "POST trade/execute").map((x) => x.status);
  rig.reached("one of two orders by a key fits its cap", answers.includes(200) && answers.some((s) => s >= 400), answers);
  // The next day the caps open again.
  await rig.sleep(15 * 3_600_000);
  await rig.minutes(10);
  rig.facts.nextDay = await rig.outcome();
}

/** 4. The emergency stop, at the worst moments: before a signature, after it, after the send. */
async function stops(rig) {
  await rig.boot();
  const stop = (on) => rig.server.inject({ method: "POST", url: "/api/settings/kill-switch", payload: on ? { on, reason: "test" } : { on } });
  const moments = [
    ["quote", "after"],
    ["simulate", "after"],
    ["sign", "before"],
    ["sign", "after"],
    ["broadcast", "before"],
    ["broadcast", "after"],
    ["getTxStatus", "before"],
  ];
  for (const [i, [method, phase]] of moments.entries()) {
    const w = await rig.wallet(`${method} ${phase}`);
    await rig.strategy(
      w,
      [
        [rig.btc, 60],
        [rig.eth, 40],
      ],
      { name: `${method} ${phase}` },
    );
    let hit = false;
    onNext(
      method,
      phase,
      async () => {
        hit = true;
        await stop(true);
        note(`stopped ${phase} ${method}`);
      },
      i % 2,
    );
    rig.pay(w, 100);
    await rig.minutes(3);
    rig.reached(`stopped ${phase} ${method}`, hit, await rig.outcome());
    await stop(false);
    await rig.minutes(12);
  }
  const done = await rig.outcome();
  rig.reached(
    "everything ends once the stop is off",
    !done.some((x) => /pending|quoted|simulated|signed|submitted/.test(x)) && has(done, "auto_buy confirmed", 10),
    done,
  );
}

/** 5. The vault is locked between a quote and its signature, and opened again. */
async function vault(rig) {
  await rig.boot();
  for (const [method, phase] of [
    ["quote", "after"],
    ["buildSwap", "after"],
    ["sign", "before"],
  ]) {
    const w = await rig.wallet(method);
    await rig.strategy(w, [[rig.btc, 100]], { name: method });
    let hit = false;
    onNext(method, phase, async () => {
      hit = true;
      await rig.server.inject({ method: "POST", url: "/api/vault/lock" });
    });
    rig.pay(w, 100);
    await rig.minutes(4);
    rig.reached(`locked ${phase} ${method}`, hit, await rig.outcome());
    // More money while it is locked: planned, never signed.
    rig.pay(w, 40);
    await rig.minutes(4);
    await rig.post("vault/unlock", { password: PASSWORD });
    await rig.minutes(12);
  }
  const done = await rig.outcome();
  rig.reached("bought after the vault is open", has(done, "auto_buy confirmed", 3), done);
}

/** 6. What can become of a sent transaction: it lands, reverts, is dropped, or nobody hears of it for a long time. */
async function fates(rig) {
  await rig.boot();
  const { chain } = rig;
  const start = async (name) => {
    const w = await rig.wallet(name);
    await rig.strategy(w, [[rig.btc, 100]], { name });
    return w;
  };
  const reverted = await start("reverted");
  onNext(
    "broadcast",
    "before",
    () => {
      chain.failNextTxs = 1;
    },
    1,
  );
  rig.pay(reverted, 60);
  await rig.minutes(15);
  rig.facts.reverted = await rig.outcome();

  // The network never takes it: the engine is told so, or only finds out.
  const lost = new Set();
  const lose = (skip, silent) =>
    onNext(
      "broadcast",
      "before",
      (call) => {
        lost.add(call.args[0].hash);
        call.instead = async () => {
          if (!silent) throw new Error("socket hang up");
        };
      },
      skip,
    );
  const status = (state) => (call) => {
    if (!lost.has(call.args[0].hash)) return;
    call.instead = async () => state();
  };
  let answer = () => ({ state: "expired" });
  let proven = true;
  hooks.push({ method: "getTxStatus", phase: "before", run: status(() => answer()) });
  hooks.push({ method: "provesNeverLanded", phase: "before", run: status(() => proven) });
  hooks.push({
    method: "broadcast",
    phase: "before",
    run: (call) => {
      if (lost.has(call.args[0].hash)) call.instead ??= async () => undefined;
    },
  });
  for (const [name, silent] of [
    ["expired", true],
    ["refused", false],
  ]) {
    const w = await start(name);
    lose(1, silent);
    rig.pay(w, 60);
    await rig.minutes(15);
    rig.facts[name] = await rig.outcome();
  }

  // Silence: neither landed nor over, for hours; then it turns out to have landed all along.
  const w = await start("silent");
  answer = () => ({ state: "pending" });
  lose(1, true);
  rig.pay(w, 60);
  await rig.minutes(50);
  const quiet = await rig.outcome();
  rig.reached("a silent transaction is waited for", has(quiet, "auto_buy submitted"), quiet);
  await rig.get("diagnostics/books");
  // An answer that says it is over, which nothing proves: it must not be bought again.
  answer = () => ({ state: "expired" });
  proven = false;
  await rig.minutes(20);
  rig.facts.unproven = await rig.outcome();
  // It lands. The simulator is told directly: what the engine sent earlier went nowhere.
  const swallowed = record.trace.filter((t) => t.what === "chain mock.broadcast" && lost.has(t.detail.args[0].hash)).at(-1).detail.args[0];
  lost.clear();
  await when(Object.getPrototypeOf(chain).broadcast.call(chain, swallowed), "the late landing");
  await rig.minutes(20);
  const done = await rig.outcome();
  rig.reached("it is found once it lands", !has(done, "auto_buy submitted") && has(done, "auto_buy confirmed", 2), done);
}

/**
 * 7. The process dies right after its `killAt`th write since the money came, and starts again: runner.mjs runs it for every write of the
 * batch, and each run must end with every step done once. Without `killAt` it never dies.
 */
async function restart(rig, killAt = Number.POSITIVE_INFINITY) {
  await rig.boot();
  const w = await rig.wallet();
  await rig.allow();
  rig.chain.maxParallelBuys = 4;
  rig.chain.sweepMax = 6;
  await rig.strategy(
    w,
    [
      [rig.btc, 40],
      [rig.eth, 40],
      [rig.doge, 20],
    ],
    forward("forward"),
  );
  rig.pay(w, 120);
  const died = await rig.killAtWrite(killAt, 120_000);
  if (died) {
    await rig.post("vault/unlock", { password: PASSWORD });
    await rig.minutes(12);
  }
  const done = await rig.outcome();
  rig.facts.died = died;
  rig.reached("the batch is done, each step once", done.length === 6 && has(done, "auto_buy confirmed", 3) && has(done, "forward confirmed", 3), done);
  const held = {};
  for (const token of [rig.usd, rig.btc, rig.eth, rig.doge])
    held[token] = [w.address, COLD].map((x) => rig.chain.balances.get(`${x.toLowerCase()}:${token}`) ?? 0n).map(String);
  rig.facts.held = held;
}

/** 8. The owner edits the basket and the strategy while the engine is planning with them. */
async function edits(rig) {
  await rig.boot();
  const w = await rig.wallet();
  const basket = await rig.basket([
    [rig.btc, 50],
    [rig.eth, 50],
  ]);
  const s = await rig.post("strategies", rig.strategyBody(w, basket));
  const inject = (method, url, payload) => rig.server.inject({ method, url: `/api/${url}`, payload });
  const statuses = [];
  const edit = (method, phase, skip, request) => onNext(method, phase, async () => void statuses.push((await inject(...request())).statusCode), skip);
  // During the scheduler's own questions to the chain, before anything is planned.
  edit("estimateSwapFee", "after", 0, () => ["PUT", `baskets/${basket.id}`, rig.basketBody([[rig.doge, 100]])]);
  rig.pay(w, 100);
  await rig.minutes(4);
  rig.facts.basket = (await rig.trades()).map((e) => `${e.assetOut} ${e.status}`);
  // After the plan, before the signature.
  edit("quote", "after", 0, () => [
    "PUT",
    `baskets/${basket.id}`,
    rig.basketBody([
      [rig.btc, 70],
      [rig.doge, 30],
    ]),
  ]);
  rig.pay(w, 100);
  await rig.minutes(4);
  edit("getBalance", "after", 1, () => ["PUT", `strategies/${s.id}`, rig.strategyBody(w, basket, { percentBps: 5_000, maxTradeUsd: 20, name: "Edited" })]);
  rig.pay(w, 100);
  await rig.minutes(4);
  edit("quote", "after", 0, () => ["PATCH", `strategies/${s.id}`, { enabled: false }]);
  rig.pay(w, 100);
  await rig.minutes(4);
  await rig.patch(`strategies/${s.id}`, { enabled: true });
  await rig.post(`strategies/${s.id}/replan`, { dryRun: true }, { status: null });
  await rig.post(`strategies/${s.id}/replan`, { dryRun: false }, { status: null });
  await rig.minutes(10);
  // Two edits at once: the second must not write over what the first one read.
  await Promise.all([
    rig.start("PUT", `strategies/${s.id}`, rig.strategyBody(w, basket, { name: "First" })),
    rig.start("PUT", `baskets/${basket.id}`, rig.basketBody([[rig.eth, 100]], { name: "Second" })),
  ]);
  rig.reached("four edits were taken", statuses.length === 4 && all(statuses, 200), statuses);
}

/** 9. The wallet runs out of coin for the network fee, and buys some first. */
async function gas(rig) {
  await rig.boot();
  const cost = 63_000_000_000_000n; // of one transaction on the simulator
  const low = await rig.wallet("Low", cost * 8n);
  await rig.strategy(
    low,
    [
      [rig.btc, 50],
      [rig.eth, 50],
    ],
    { name: "Low" },
  );
  await rig.patch("settings", { gasReserve: { mock: String(cost * 10n) } });
  rig.pay(low, 200);
  await rig.minutes(8);
  const done = await rig.outcome();
  rig.reached("coin was bought first", has(done, "gas_topup confirmed"), done);
  const dry = await rig.wallet("Dry", cost / 2n);
  const s = await rig.strategy(dry, [[rig.btc, 100]], { name: "Dry" });
  rig.pay(dry, 100);
  await rig.minutes(8);
  rig.facts.dry = (await rig.get(`strategies/${s.id}`)).state.waitingReason;
  rig.chain.injectDeposit(dry.address, NATIVE, E18);
  await rig.minutes(25);
  rig.reached("bought once it has coin", (await rig.trades()).filter((e) => e.walletId === dry.id && e.status === "confirmed").length > 0, await rig.outcome());
}

/** 10. A token that can't be bought is set aside, its alternative stands in for it, and the money of a share that waits is kept. */
async function setAside(rig) {
  await rig.boot();
  const w = await rig.wallet();
  const thin = rig.token(10, { poolDepthUsd: 300 });
  const spare = rig.token(12);
  const s = await rig.strategy(
    w,
    [
      [rig.btc, 40],
      [rig.rug, 20],
      [thin, 30, { alternatives: [spare] }],
      ["cash", 10],
    ],
    { maxPriceImpactBps: 200 },
  );
  for (let i = 0; i < 4; i++) {
    rig.pay(w, 200);
    await rig.minutes(3);
    await rig.sleep(30 * 60_000);
    await rig.minutes(2);
  }
  const trades = await rig.trades();
  rig.facts.trades = trades.map((e) => `${e.assetOut} ${e.status} ${e.error ?? ""}`);
  rig.reached(
    "a token was refused",
    trades.some((e) => e.assetOut === rig.rug && e.status !== "confirmed"),
  );
  rig.reached(
    "the alternative was bought",
    trades.some((e) => e.assetOut === spare && e.status === "confirmed"),
  );
  rig.facts.waits = (await rig.get(`strategies/${s.id}`)).state.waitingReason;
  await rig.post("executions/cancel-held", undefined, { status: null });
  const failed = trades.find((e) => e.status === "failed" || e.status === "skipped");
  if (failed) await rig.post(`executions/${failed.id}/retry`, undefined, { status: null });
  await rig.sleep(7 * 3_600_000);
  await rig.minutes(10);
}

/** 11. What was bought goes on: forwarded, paid directly, several in one transaction, and not at all once its recipient is gone. */
async function delivery(rig) {
  await rig.boot();
  await rig.wallet("Vault");
  const entry = await rig.allow();
  const cold = entry.id;
  const items = [
    [rig.btc, 40],
    [rig.eth, 40],
    [rig.doge, 20],
  ];
  const run = async (name, over, before = () => {}) => {
    const w = await rig.wallet(name);
    await rig.strategy(w, items, { name, ...over });
    await before(w);
    rig.pay(w, 150);
    await rig.minutes(6);
    rig.facts[name] = await rig.outcome();
    return w;
  };
  await run("forward", forward("forward"));
  await run("direct", forward("direct_or_defer"));
  await run("direct or forward", forward("direct_or_forward"), () => void rig.chain.directUnsupported.add(rig.eth));
  await run("defer", forward("direct_or_defer"));
  await run("sweep", forward("forward"), () => {
    rig.chain.sweepMax = 6;
    rig.chain.maxParallelBuys = 4;
    rig.chain.failsInSweep.add(rig.doge);
  });
  rig.chain.recipientSetup.add(COLD);
  await run("account first", forward("direct_or_forward"));
  // The recipient leaves the address book between the buy and the transfer.
  // A strategy that pays it holds it there, so the owner points them all elsewhere first.
  let removed = 0;
  onNext(
    "broadcast",
    "before",
    async () => {
      const all = (await rig.server.inject({ url: "/api/strategies" })).json();
      for (const s of all) {
        const payload = { ...rig.strategyBody({ id: s.walletId }, { id: s.allocation.basketId }), name: s.name, destination: { mode: "hold" } };
        await rig.server.inject({ method: "PUT", url: `/api/strategies/${s.id}`, payload });
      }
      removed = (await rig.server.inject({ method: "DELETE", url: `/api/address-book/${cold}` })).statusCode;
    },
    1,
  );
  const w = await run("recipient gone", forward("forward"));
  rig.reached("the recipient was removed", removed === 200, removed);
  const gone = (await rig.trades()).filter((e) => e.walletId === w.id);
  rig.reached(
    "nothing goes to a removed recipient",
    gone.length > 0 && !gone.some((e) => e.kind === "forward" && e.status === "confirmed"),
    gone.map((e) => `${e.kind} ${e.status} ${e.error ?? ""}`),
  );
  await rig.minutes(15);
  rig.reached("forwards were confirmed", has(await rig.outcome(), "forward confirmed", 5));
}

/** 12. A one-time run: looked at, planned, agreed to and executed, each step asked for twice; and one whose plan went stale. */
async function runs(rig) {
  await rig.boot();
  const w = await rig.wallet();
  const s = await rig.strategy(
    w,
    [
      [rig.btc, 60],
      [rig.eth, 40],
    ],
    { enabled: false },
  );
  const { secret } = await rig.post("api-keys", { name: "agent", scope: "admin" });
  rig.pay(w, 500);
  await rig.minutes(2);
  await rig.get(`strategies/${s.id}/preflight`);
  const body = { strategyId: s.id, asset: rig.usd, amount: "100000000" };
  const early = await rig.post("runs", body);
  const run = await rig.post("runs", body);
  await rig.post(`runs/${run.id}/execute`, undefined, { status: null });
  await rig.post(`runs/${run.id}/confirm`, { planHash: "0".repeat(64) }, { status: null });
  for (let i = 0; i < 2; i++) await rig.post(`runs/${run.id}/confirm`, { planHash: run.planHash }, { status: null, key: secret });
  await Promise.all([1, 2].map(() => rig.start("POST", `runs/${run.id}/execute`)));
  await rig.minutes(4);
  await rig.post(`runs/${run.id}/execute`, undefined, { status: null });
  const done = await rig.get(`runs/${run.id}`);
  const trades = await rig.outcome();
  rig.reached("the run was executed once", done.status === "done" && trades.length === 2 && all(trades, "auto_buy confirmed"), [done.status, trades]);
  await rig.post(`runs/${early.id}/confirm`, { planHash: early.planHash }, { status: null });
  const stale = await rig.post("runs", { ...body, amount: "max" });
  await rig.minutes(90);
  await rig.post(`runs/${stale.id}/confirm`, { planHash: stale.planHash }, { status: null });
  await rig.post(`strategies/${s.id}/fund`, { asset: rig.usd, amount: "50000000", runNow: true }, { status: null });
  await rig.minutes(4);
}

/** 13. Converting and sending by hand and by key, each request sent twice with the same key of its own. */
async function moves(rig) {
  await rig.boot();
  const w = await rig.wallet();
  await rig.allow();
  const other = await rig.wallet("Other");
  await rig.put("primary-wallets/mock", { walletId: other.id });
  rig.chain.injectDeposit(w.address, rig.btc, 200_000n);
  rig.chain.injectDeposit(w.address, rig.eth, E18 / 10n);
  rig.pay(w, 300);
  await rig.minutes(2);
  const convert = async (to, inputs, groupId) => {
    const plan = await rig.post("convert/preview", { walletId: w.id, asset: rig.usd, to, inputs });
    rig.facts[groupId] = [plan.ready, plan.blockers];
    const body = { ...plan.confirmation, groupId, confirm: true };
    await Promise.all([1, 2].map(() => rig.start("POST", "convert/execute", body)));
    await rig.minutes(3);
    await rig.post("convert/execute", body, { status: null });
    return rig.get(`convert/${groupId}`, { status: null });
  };
  const kept = await convert({ kind: "self" }, [{ asset: rig.btc, amount: "100000" }], "convert-self-1");
  rig.reached("converted once", kept.total === 1 && kept.done === 1, kept);
  const sent = await convert(
    { kind: "address", address: COLD },
    [
      { asset: rig.btc, amount: "max" },
      { asset: rig.eth, amount: "max" },
      { asset: rig.usd, amount: "50000000" },
    ],
    "convert-send-1",
  );
  rig.reached("converted and sent", sent.total === 3 && sent.done === 3, sent);

  const withdraw = { walletId: w.id, asset: rig.usd, amount: "20000000", to: COLD, confirm: true, idempotencyKey: "withdraw-once-1" };
  await Promise.all([1, 2].map(() => rig.start("POST", "withdraw", withdraw)));
  await rig.post("withdraw", { ...withdraw, to: "0x2222222222222222222222222222222222222222", idempotencyKey: "withdraw-new-1" }, { status: null });
  await rig.minutes(2);

  await rig.patch("settings/key-sends", { dailyUsd: 30, password: PASSWORD });
  const { secret } = await rig.post("api-keys", { name: "sender", scope: "full", password: PASSWORD });
  const preview = await rig.post("send/preview", { walletId: w.id, asset: rig.usd, amount: "20000000", to: { kind: "primary" } }, { key: secret });
  const send = { ...preview.confirmation, idempotencyKey: "send-once-1", confirm: true };
  await Promise.all([1, 2].map(() => rig.start("POST", "send/execute", send, { key: secret })));
  await rig.start("POST", "send/execute", { ...send, idempotencyKey: "send-again-1" }, { key: secret });
  await rig.minutes(3);
  const executed = (await rig.trades()).filter((e) => e.kind === "withdraw");
  rig.reached(
    "each withdrawal once",
    executed.length === 3 && executed.every((e) => e.status === "confirmed"),
    executed.map((e) => [e.amountIn, e.status, e.toAddress]),
  );
  const asked = await rig.post(
    "transfer-requests",
    { fromWalletId: w.id, toWalletId: other.id, assets: [{ asset: rig.usd, amount: "10000000" }] },
    { key: secret },
  );
  await rig.post(`transfer-requests/${asked.id}/approve`, undefined, { status: null });
  await rig.minutes(2);
}

/** 14. Strategies are closed: with money that is released, handed on, sent out or converted, with a buy on its way, and empty. */
async function closing(rig) {
  await rig.boot();
  await rig.wallet("Vault");
  await rig.allow();
  const confirm = "CLOSE STRATEGY";
  const make = async (name, dollars, percentBps = 10_000) => {
    const w = await rig.wallet(name);
    const s = await rig.strategy(w, [[rig.btc, 100]], { name, minBatchUsd: 500, percentBps });
    if (dollars > 0) rig.pay(w, dollars);
    await rig.minutes(2);
    return [w, s];
  };
  const close = async (s, pot) => {
    await rig.get(`strategies/${s.id}/close-preview`);
    const answer = await rig.post(`strategies/${s.id}/close`, { pot, confirm }, { status: null });
    await rig.minutes(4);
    rig.facts[s.name] = answer.strategy?.lifecycle ?? answer;
    return answer;
  };
  const [, empty] = await make("empty", 0);
  await close(empty, { action: "release" });
  await rig.post(`strategies/${empty.id}/archive`, undefined, { status: null });
  const [, released] = await make("released", 40);
  await close(released, { action: "release" });
  const [w, from] = await make("handed on", 40, 5_000);
  const to = await rig.strategy(w, [[rig.eth, 100]], { name: "heir", minBatchUsd: 500, percentBps: 5_000 });
  await close(from, { action: "transfer", strategyId: to.id });
  const [, sent] = await make("sent", 40);
  await close(sent, { action: "send", to: COLD });
  const [, last] = await make("last buy", 40);
  await close(last, { action: "final_investment" });

  // With a signed buy on its way.
  const busy = await rig.wallet("busy");
  const s = await rig.strategy(
    busy,
    [
      [rig.btc, 50],
      [rig.eth, 50],
    ],
    { name: "busy" },
  );
  let status = 0;
  onNext(
    "broadcast",
    "before",
    async () => {
      const res = await rig.server.inject({ method: "POST", url: `/api/strategies/${s.id}/close`, payload: { pot: { action: "release" }, confirm } });
      status = res.statusCode;
    },
    1,
  );
  rig.pay(busy, 100);
  await rig.minutes(10);
  rig.reached("closed during a buy", status === 200, [status, (await rig.get(`strategies/${s.id}`)).lifecycle]);
  await rig.post(`strategies/${s.id}/close`, { pot: { action: "release" }, confirm: "no" }, { status: null });
}

export const scenarios = { deposit, savings, caps, stops, vault, fates, restart, edits, gas, setAside, delivery, runs, moves, closing, lanes };
