/**
 * 15. A basket on two chains. Ethereum and BNB Smart Chain are simulator drivers under those names; Relay and the price services answer
 * from here. What Relay "returns" is its recorded quote (test/fixtures/relay) rewritten for what was asked, so the guards that read it run
 * as they do on the real one.
 */
import { readFileSync } from "node:fs";
import { PASSWORD } from "./rig.mjs";
import { hosts, note, now } from "./world.mjs";

const PHRASE = `${"abandon ".repeat(11)}about`; // the published test phrase
const RECORDED = new URL("../../apps/server/test/fixtures/relay/ethereum-usdt-to-bsc-usdc-10.json", import.meta.url);
const DEPOSITORY = "0x4cd00e387622c35bddb9b4c962c136462338bc31";
const ROUTER = "0x0729e2a4716d9f7dd17858d5d504426d228697f7";
const SOLVER = "0xf70da97812cb96acdf810712aa562db8dfa3dbef";
const COIN_USD = 600; // the simulator's coin
const CHAINS = {
  1: { chain: "ethereum", protocol: "ethereum", wrapped: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" },
  56: { chain: "bsc", protocol: "bnb", wrapped: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c", usdc: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d" },
};
const DOLLARS = [
  { address: CHAINS[1].usdc, symbol: "USDC", decimals: 6 },
  { address: "0xdac17f958d2ee523a2206206994597c13d831ec7", symbol: "USDT", decimals: 6 },
  { address: CHAINS[56].usdc, symbol: "USDC", decimals: 18 },
  { address: "0x55d398326f99059ff775485246999027b3197955", symbol: "USDT", decimals: 18 },
];
const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const PRICES = { [ETH_TOKEN]: 10, [BSC_TOKEN]: 4, [CHAINS[1].wrapped]: COIN_USD, [CHAINS[56].wrapped]: COIN_USD };
const word = (value) => BigInt(value).toString(16).padStart(64, "0");
const decimalsOf = (asset) => DOLLARS.find((d) => d.address === asset.toLowerCase()).decimals;

/** Relay: quotes what is asked for, and tells how a request ended once its deposit is on the chain. */
class Relay {
  requests = new Map();
  /** How the next deposits end: they are filled, or sent back. */
  ends = "success";
  #orderId;
  #count = 0;
  constructor(orderId) {
    this.#orderId = orderId;
  }

  quote(ask) {
    const q = structuredClone(JSON.parse(readFileSync(RECORDED, "utf8")).response);
    const [from, to] = [CHAINS[ask.originChainId], CHAINS[ask.destinationChainId]];
    const amount = BigInt(ask.amount);
    const units = amount * 10n ** BigInt(18 - decimalsOf(ask.originCurrency));
    const out = ((units / 10n ** BigInt(18 - decimalsOf(ask.destinationCurrency))) * 9_990n) / 10_000n;
    const floor = (out * 9_970n) / 10_000n;
    const deadline = Math.floor(now() / 1000) + 3_600;
    const router = `0x${word(ROUTER)}`;
    q.requestId = `0x${word(0xabc000 + ++this.#count)}`;
    q.details.sender = ask.user;
    q.details.recipient = ask.recipient;
    q.details.currencyIn = { currency: { chainId: ask.originChainId, address: ask.originCurrency }, amount: ask.amount };
    q.details.currencyOut = {
      currency: { chainId: ask.destinationChainId, address: ask.destinationCurrency },
      amount: String(out),
      minimumAmount: String(floor),
    };
    const { v2 } = q.protocol;
    const refund = (chainId, recipient, currency) => ({ chainId, recipient, currency, minimumAmount: "0", deadline, extraData: router });
    v2.orderData.inputs = [
      {
        payment: { chainId: from.protocol, currency: ask.originCurrency, amount: ask.amount, weight: "1" },
        refunds: [refund(from.protocol, ask.refundTo, ask.originCurrency), refund(to.protocol, ask.recipient, ask.destinationCurrency)],
      },
    ];
    v2.orderData.output = {
      chainId: to.protocol,
      payments: [{ recipient: ask.recipient, currency: ask.destinationCurrency, minimumAmount: String(floor), expectedAmount: String(out) }],
      calls: [],
      deadline,
      extraData: router,
    };
    v2.paymentDetails = { chainId: from.protocol, depository: DEPOSITORY, currency: ask.originCurrency, amount: ask.amount };
    v2.orderId = this.#orderId(v2.orderData);
    const step = (id, target, data) => ({
      id,
      kind: "transaction",
      items: [{ status: "incomplete", data: { from: ask.user, to: target, data, value: "0", chainId: ask.originChainId } }],
    });
    q.steps = [
      step("approve", ask.originCurrency, `0x095ea7b3${word(DEPOSITORY)}${word(amount)}`),
      step("deposit", DEPOSITORY, `0xe8017952${word(ask.user)}${word(ask.originCurrency)}${word(amount)}${v2.orderId.slice(2)}`),
    ];
    this.requests.set(q.requestId, { orderId: v2.orderId, ask, out, from: from.chain, to: to.chain, status: "waiting", txHashes: [] });
    return q;
  }

  /** A deposit landed: the solver pays on the other chain, or the money comes back. */
  paid(orderId, drivers) {
    for (const r of this.requests.values()) {
      if (r.orderId !== orderId || r.status !== "waiting") continue;
      r.status = "pending";
      const [chain, owner, asset, amount] =
        this.ends === "success"
          ? [r.to, r.ask.recipient, r.ask.destinationCurrency, r.out]
          : [r.from, r.ask.refundTo, r.ask.originCurrency, BigInt(r.ask.amount)];
      const ends = this.ends;
      this.ends = "success";
      r.finish = () => {
        const driver = drivers.get(chain);
        const hash = driver.injectDeposit(owner, asset, amount);
        driver.deposits.at(-1).from = SOLVER;
        r.status = ends;
        r.txHashes = [hash];
        note(`relay ${ends}`, { chain, owner, asset, amount });
      };
      setTimeout(r.finish, 8_000);
    }
  }
  underWay = () => [...this.requests.values()].filter((r) => r.status === "pending");

  status(id) {
    const r = this.requests.get(id);
    return { status: r?.status ?? "unknown", txHashes: r?.txHashes ?? [] };
  }
}

/** The price services: one deep pool against the chain's USDC for each token, and a second source that agrees. */
function pricePool(chainName, address) {
  const info = Object.values(CHAINS).find((c) => c.chain === chainName);
  const priceUsd = PRICES[address];
  if (!info || !priceUsd) return [];
  const side = 2_000_000;
  return [
    {
      chainId: chainName,
      url: `https://dexscreener.com/${chainName}/${address}`,
      pairAddress: `0x${address.slice(4)}ee`,
      baseToken: { address, name: "Token", symbol: "TKN" },
      quoteToken: { address: info.usdc },
      priceUsd: String(priceUsd),
      priceNative: String(priceUsd),
      volume: { h24: 1_000_000 },
      liquidity: { usd: 2 * side, base: side / priceUsd, quote: side },
      marketCap: 1e9,
      fdv: 1e9,
      pairCreatedAt: Date.parse("2024-01-01"),
    },
  ];
}

function answerFrom(relay) {
  hosts.set("api.relay.link", ({ url, body }) => (url.pathname.startsWith("/quote/") ? relay.quote(body) : relay.status(url.searchParams.get("requestId"))));
  hosts.set("api.dexscreener.com", ({ url }) => {
    const [, , , chain, list] = url.pathname.split("/");
    return (list ?? "").split(",").flatMap((address) => pricePool(chain, address));
  });
  const list = (chainId, tokens) => () => ({
    name: "List",
    tokens: tokens.map(([address, symbol, decimals]) => ({ chainId, address, symbol, name: symbol, decimals })),
  });
  hosts.set(
    "tokens.uniswap.org",
    list(1, [
      [CHAINS[1].wrapped, "WETH", 18],
      [ETH_TOKEN, "ETHT", 18],
      [CHAINS[1].usdc, "USDC", 6],
    ]),
  );
  hosts.set(
    "tokens.pancakeswap.finance",
    list(56, [
      [CHAINS[56].wrapped, "WBNB", 18],
      [BSC_TOKEN, "BSCT", 18],
      [CHAINS[56].usdc, "USDC", 18],
    ]),
  );
  hosts.set("coins.llama.fi", ({ url }) => ({
    coins: Object.fromEntries(
      decodeURIComponent(url.pathname.split("/").at(-1))
        .split(",")
        .flatMap((id) => {
          const price = PRICES[id.split(":")[1]?.toLowerCase()];
          return price && url.pathname.includes("/prices/") ? [[id, { price, timestamp: Math.floor(now() / 1000), confidence: 0.99 }]] : [];
        }),
    ),
  }));
}

export async function lanes(rig) {
  for (const d of DOLLARS) rig.code.simulator.registerMockToken({ ...d, name: d.symbol, priceUsd: 1 });
  rig.code.simulator.registerMockToken({ address: ETH_TOKEN, symbol: "ETHT", name: "Token on Ethereum", decimals: 18, priceUsd: PRICES[ETH_TOKEN] });
  rig.code.simulator.registerMockToken({ address: BSC_TOKEN, symbol: "BSCT", name: "Token on BNB", decimals: 18, priceUsd: PRICES[BSC_TOKEN] });
  const relay = new Relay(rig.code.relayOrderId);
  answerFrom(relay);
  const drivers = new Map();

  const LaneDriver = class extends rig.code.simulator.MockDriver {
    kind = "evm";
    constructor(chain, real) {
      super();
      this.chain = chain;
      // Keys and addresses are the chain's own.
      for (const method of ["addressFromSecret", "generateKey", "parseSecret", "isValidAddress"]) this[method] = (...args) => real[method](...args);
    }
    async broadcast(signed) {
      const before = this.txs.has(signed.hash);
      await super.broadcast(signed);
      const { data, signer } = JSON.parse(Buffer.from(signed.raw, "base64").toString());
      if (before || this.txs.get(signed.hash).status !== "confirmed" || !data?.startsWith("0xe8017952")) return;
      const asset = `0x${data.slice(10 + 64 + 24, 10 + 128)}`;
      this.debit(signer, asset, BigInt(`0x${data.slice(10 + 128, 10 + 192)}`));
      relay.paid(`0x${data.slice(10 + 192)}`, drivers);
    }
  };

  await rig.boot({ DIVERSIFY_CHAINS: "mock,ethereum,bsc", DIVERSIFY_ALLOW_LIVE: "true" }, (app, life) => {
    const get = app.chains.get.bind(app.chains);
    const made = new Map(["ethereum", "bsc"].map((chain) => [chain, new LaneDriver(chain, get(chain))]));
    for (const [chain, driver] of made) {
      drivers.set(chain, driver);
      rig.adopt(chain, driver, life);
    }
    app.chains.get = (chain) => made.get(chain) ?? get(chain);
  });

  await rig.post("vault/init", { password: PASSWORD });
  await rig.post("vault/seed", { mode: "import", mnemonic: PHRASE });
  await rig.patch("settings/cross-chain", { enabled: true, autoLanes: true, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000, maxBridgeFeePct: 2 });
  await rig.post("settings/trading-mode", { mode: "live", confirmPhrase: "I understand real funds will be spent" });
  const wallet = await rig.post("wallets", { mode: "derive", chain: "ethereum", label: "Deposits", role: "deposit" });
  const basket = await rig.post("baskets", {
    name: "Two chains",
    chain: "ethereum",
    items: [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ],
  });
  const s = await rig.post("strategies", {
    ...rig.strategyBody(wallet, basket),
    triggerAssets: ["*"],
    laneTransfers: true,
  });
  const bsc = (await rig.get("wallets")).find((w) => w.id === s.lanes.find((l) => l.chain === "bsc").walletId);
  for (const [chain, w] of [
    ["ethereum", wallet],
    ["bsc", bsc],
  ])
    drivers.get(chain).injectDeposit(w.address, "native", 10n ** 18n);
  await rig.minutes(2);

  await rig.post("tokens/sync", { chain: "bsc" }, { status: null });
  const usdc = CHAINS[1].usdc;
  const pay = (dollars) => drivers.get("ethereum").injectDeposit(wallet.address, usdc, BigInt(dollars * 1e6));
  const ops = async () => (await rig.get("crosschain/bridges")).items ?? (await rig.get("crosschain/bridges"));
  pay(500);
  await rig.minutes(5);
  rig.facts.strategy = (await rig.get(`strategies/${s.id}`)).state;
  rig.facts.first = await ops();
  const waiting = rig.facts.first.find((o) => o.state === "PLANNED" || o.state === "AWAITING_APPROVAL");
  rig.reached("the first transfer waits for the owner", waiting);
  await rig.post(`crosschain/bridges/${waiting.id}/approve`, { planHash: waiting.planHash, confirm: true });
  await rig.minutes(10);
  const states = async () => (await ops()).map((o) => o.state);
  rig.reached("the money arrived", (await states()).includes("DELIVERED"), await states());
  // The next one goes by itself; the process restarts while the money is on its way.
  pay(500);
  while (relay.underWay().length === 0) await rig.pass(500);
  await rig.kill();
  await rig.post("vault/unlock", { password: PASSWORD });
  for (const r of relay.underWay()) r.finish();
  await rig.minutes(15);
  // And one that Relay sends back.
  relay.ends = "refund";
  pay(500);
  await rig.minutes(30);
  rig.facts.states = await states();
  rig.facts.strategy = (await rig.get(`strategies/${s.id}`)).state;
  rig.facts.trades = (await rig.trades()).map((e) => `${e.chain} ${e.assetOut} ${e.status} ${e.error ?? ""}`);
  rig.reached(
    "bought on both chains",
    ["ethereum", "bsc"].every((c) => rig.facts.trades.some((t) => t.startsWith(c) && t.includes("confirmed"))),
  );
}
