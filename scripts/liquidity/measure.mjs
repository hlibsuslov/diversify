#!/usr/bin/env node
/**
 * Where tokenized stocks can be bought, by venue (docs/research/2026-12-28-stock-routes.md):
 *
 *   node scripts/liquidity/measure.mjs quotes [--issuer=xstocks|ondo] [--sample=50] [--seed=20261228] [--usd=100] [--out=file.json]
 *     [--venues=order,cowBnb] [--wallet=<a public Solana address>]
 *   node scripts/liquidity/measure.mjs fills  [--chain=ethereum|bsc] [--blocks=10000] [--out=file.json]
 *
 * `quotes` takes a seeded sample of an issuer's tokens that exist on Solana, Ethereum and BNB Chain, asks every venue what a buy with
 * USDC (BNB Chain: USDT) pays, and compares it with the issuer's own price of the share. With `--wallet` the venue `built` is asked too: the
 * order Jupiter's market makers would sign for that wallet, which is less than what they price for nobody. `fills` reads CoW Protocol's Trade events from a
 * public node: which stock tokens were really settled there, and for how much. Read-only: no wallet, no key, nothing signed. Quotes name
 * nobody (0x…01 where an address is required). Everything is paced under the public limits; 50 tokens take about seven minutes.
 */
import { writeFileSync } from "node:fs";

const [mode] = process.argv.slice(2);
const flag = (name, or) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? or;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One pace per host: Jupiter without a key answers one request in two seconds, CoW 120 a minute (its headers), KyberSwap three a second. */
const PACE = { "api.jup.ag": 2_100, "api.cow.fi": 600, "aggregator-api.kyberswap.com": 400, "api.xstocks.fi": 120 };
const nextAt = new Map();
async function ask(url, body) {
  const { host } = new URL(url);
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(Date.now(), nextAt.get(host) ?? 0);
    nextAt.set(host, at + (PACE[host] ?? 200));
    await sleep(Math.max(0, at - Date.now()));
    const res = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { accept: "application/json", "x-client-id": "diversify-selfhosted", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    }).catch((err) => ({ status: 0, json: async () => ({ error: String(err) }) }));
    if ((res.status === 429 || res.status === 0) && attempt < 3) {
      await sleep(10_000 * (attempt + 1));
      continue;
    }
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }
}

/** mulberry32, as engine/benchmark.ts: the same seed picks the same tokens. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function sampleOf(list, n, seed) {
  const random = seeded(seed);
  const all = list.toSorted((a, b) => (a.symbol < b.symbol ? -1 : 1));
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, n);
}

const XSTOCKS = "https://api.xstocks.fi/api/v2/public/assets";
async function xstocks() {
  const nodes = [];
  for (let page = 0; ; page++) {
    const { body } = await ask(`https://api.xstocks.fi/api/v1/token?page=${page}&pageSize=500`);
    nodes.push(...(body.nodes ?? []));
    if (!body.page?.hasNextPage) break;
  }
  return nodes;
}
const on = (node, network) => node.deployments.find((d) => d.network === network)?.address ?? null;

/** Tokens a buy makes sense for: a US share, issued today, not halted, on all three chains. */
async function xstocksTokens(nodes) {
  return nodes.flatMap((n) => {
    const token = {
      symbol: n.symbol,
      priceOf: n.symbol,
      solana: on(n, "Solana")?.replace("svm:", ""),
      ethereum: on(n, "Ethereum"),
      bsc: on(n, "BinanceSmartChain"),
    };
    const usable = n.symbol.endsWith("x") && (n.underlyingIsin ?? "").startsWith("US") && !n.isTradingHalted && n.allowedOperations.includes("Issuance");
    return usable && token.solana && token.ethereum && token.bsc ? [token] : [];
  });
}
/** Ondo's list, its Solana mints from Jupiter's verified list, priced by the xStocks token of the same ticker (Ondo's dividends are left out). */
async function ondoTokens(nodes) {
  const { body: list } = await ask("https://raw.githubusercontent.com/ondoprotocol/ondo-global-markets-token-list/main/tokenlist.json");
  const { body: verified } = await ask("https://api.jup.ag/tokens/v2/tag?query=verified");
  const priced = new Set(nodes.map((n) => n.symbol));
  const of = (chainId) => new Map(list.tokens.filter((t) => t.chainId === chainId).map((t) => [t.symbol, t.address]));
  const [ethereum, bsc] = [of(1), of(56)];
  const solana = new Map(verified.filter((t) => t.tags?.includes("ondo")).map((t) => [t.symbol, t.id]));
  return [...ethereum.keys()].flatMap((symbol) => {
    const priceOf = `${symbol.replace(/on$/, "")}x`;
    const token = { symbol, priceOf, solana: solana.get(symbol), ethereum: ethereum.get(symbol), bsc: bsc.get(symbol) };
    return token.solana && token.bsc && priced.has(priceOf) ? [token] : [];
  });
}

const USDC_SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_ETHEREUM = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const USDT_BSC = "0x55d398326f99059fF775485246999027B3197955";
const NOBODY = "0x0000000000000000000000000000000000000001";

const jupiter = async (path, mint, usd, more = "") => {
  const { body } = await ask(`https://api.jup.ag/swap/${path}?inputMint=${USDC_SOLANA}&outputMint=${mint}&amount=${Math.round(usd * 1e6)}${more}`);
  // Asked for a wallet, only an order with its transaction counts.
  if (!Number(body.outAmount) || (more && !body.transaction)) return { why: body.errorMessage ?? body.error ?? body.errorCode ?? "no answer" };
  return { raw: Number(body.outAmount), via: body.router ?? "metis", ...(body.feeBps !== undefined ? { feeBps: body.feeBps } : {}) };
};
const WALLET = flag("wallet");
/** Each venue as a function of a token and a size; `built` only with a wallet to build for. */
const VENUES = {
  metis: (t, usd) => jupiter("v1/quote", t.solana, usd),
  order: (t, usd) => jupiter("v2/order", t.solana, usd),
  ...(WALLET ? { built: (t, usd) => jupiter("v2/order", t.solana, usd, `&taker=${WALLET}&excludeRouters=metis,dflow,okx`) } : {}),
  cowEth: (t, usd) => cow("mainnet", USDC_ETHEREUM, 6, t.ethereum, usd),
  cowBnb: (t, usd) => cow("bnb", USDT_BSC, 18, t.bsc, usd),
  kyberEth: (t, usd) => kyber("ethereum", USDC_ETHEREUM, 6, t.ethereum, usd),
  kyberBnb: (t, usd) => kyber("bsc", USDT_BSC, 18, t.bsc, usd),
};
const venues = (flag("venues")?.split(",") ?? Object.keys(VENUES)).filter((v) => VENUES[v]);
const cow = async (network, sell, decimals, token, usd) => {
  const amount = BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(decimals - 6);
  const request = { sellToken: sell, buyToken: token, from: NOBODY, kind: "sell", sellAmountBeforeFee: amount.toString(), priceQuality: "verified" };
  const { body } = await ask(`https://api.cow.fi/${network}/api/v1/quote`, request);
  if (!body.quote) return { why: body.errorType ?? "no answer" };
  return { tokens: Number(body.quote.buyAmount) / 1e18, verified: body.verified, networkUsd: Number(body.quote.feeAmount) / 10 ** decimals };
};
const kyber = async (chain, sell, decimals, token, usd) => {
  const amount = BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(decimals - 6);
  const { body } = await ask(`https://aggregator-api.kyberswap.com/${chain}/api/v1/routes?tokenIn=${sell}&tokenOut=${token}&amountIn=${amount}`);
  const s = body.data?.routeSummary;
  if (!s) return { why: body.message ?? "no answer" };
  return { tokens: Number(s.amountOut) / 1e18, via: [...new Set(s.route.flat().map((h) => h.exchange))].slice(0, 3).join("+") };
};

async function quotes() {
  const issuer = flag("issuer", "xstocks");
  const usd = flag("usd", "100").split(",").map(Number);
  const nodes = await xstocks();
  const eligible = issuer === "ondo" ? await ondoTokens(nodes) : await xstocksTokens(nodes);
  const only = flag("tokens")?.split(",");
  const sample = only ? eligible.filter((t) => only.includes(t.symbol)) : sampleOf(eligible, Number(flag("sample", "50")), Number(flag("seed", "20261228")));
  const startedAt = new Date().toISOString();
  const rows = [];
  for (const t of sample) {
    // xStocks' balances on Solana are raw units: shares = raw × multiplier; on EVM the balance is in shares already (docs.xstocks.fi).
    const { body: m } = await ask(`${XSTOCKS}/${t.priceOf}/multiplier?network=Solana`);
    const multiplier = issuer === "xstocks" ? (m.currentMultiplier ?? 1) : 1;
    for (const size of usd) {
      const { body: p } = await ask(`${XSTOCKS}/${t.priceOf}/price-data`);
      const answers = Object.fromEntries(await Promise.all(venues.map(async (v) => [v, await VENUES[v](t, size)])));
      const row = { symbol: t.symbol, usd: size, ref: p.quote ?? null };
      for (const [venue, a] of Object.entries(answers)) {
        const shares = a.raw === undefined ? a.tokens : (a.raw / (issuer === "ondo" ? 1e9 : 1e8)) * multiplier;
        const { raw: _raw, tokens: _tokens, ...rest } = a;
        // How much less than the share's price the buy gets, %.
        row[venue] = shares === undefined ? rest : { costPct: row.ref ? Math.round((1 - (shares * row.ref) / size) * 10_000) / 100 : null, ...rest };
      }
      rows.push(row);
      console.error(row.symbol, size, ...Object.keys(answers).map((v) => `${v} ${row[v].costPct ?? row[v].why}`));
    }
  }
  report({ mode, issuer, startedAt, finishedAt: new Date().toISOString(), listed: nodes.length, eligible: eligible.length, sampled: sample.length, rows });
}

function report(result) {
  const out = flag("out");
  if (out) writeFileSync(out, `${JSON.stringify(result, null, 0).replaceAll('},{"symbol"', '},\n{"symbol"').replaceAll('},{"block"', '},\n{"block"')}\n`);
  if (!result.rows[0]?.usd || result.mode !== "quotes") return;
  for (const usd of new Set(result.rows.map((r) => r.usd))) {
    const rows = result.rows.filter((r) => r.usd === usd);
    for (const venue of venues) {
      const costs = rows.flatMap((r) => (typeof r[venue].costPct === "number" ? [r[venue].costPct] : [])).sort((a, b) => a - b);
      const within = (pct) => costs.filter((c) => Math.abs(c) <= pct).length;
      const verified = rows.filter((r) => r[venue].verified === true).length;
      console.log(
        `$${usd} ${venue}: quoted ${costs.length}/${rows.length}, within 1% ${within(1)}, 1.5% ${within(1.5)}, 3% ${within(3)}, median ${costs[Math.floor(costs.length / 2)] ?? "-"}%` +
          (venue.startsWith("cow") ? `, verified ${verified}` : ""),
      );
    }
  }
}

/** GPv2Settlement, the same address on every chain, and its Trade(owner, sellToken, buyToken, sellAmount, buyAmount, feeAmount, orderUid). */
const SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";
const TRADE = "0xa07a543ab8a018198e99ca0184c93fe9050a79400a0a723441f84de1d972cc17";
const CHAINS = {
  ethereum: {
    rpc: "https://ethereum-rpc.publicnode.com",
    network: "Ethereum",
    id: 1,
    stables: { [USDC_ETHEREUM.toLowerCase()]: 6, "0xdac17f958d2ee523a2206206994597c13d831ec7": 6 },
  },
  bsc: {
    rpc: "https://bsc-rpc.publicnode.com",
    network: "BinanceSmartChain",
    id: 56,
    stables: { [USDT_BSC.toLowerCase()]: 18, "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d": 18 },
  },
};
async function fills() {
  const chain = CHAINS[flag("chain", "ethereum")];
  const rpc = async (method, params) => {
    const { body } = await ask(chain.rpc, { jsonrpc: "2.0", id: 1, method, params });
    if (body.error) throw new Error(body.error.message);
    return body.result;
  };
  const { body: ondo } = await ask("https://raw.githubusercontent.com/ondoprotocol/ondo-global-markets-token-list/main/tokenlist.json");
  const symbols = new Map([
    ...(await xstocks()).flatMap((n) => (on(n, chain.network) ? [[on(n, chain.network).toLowerCase(), n.symbol]] : [])),
    ...ondo.tokens.filter((t) => t.chainId === chain.id && t.symbol.endsWith("on")).map((t) => [t.address.toLowerCase(), t.symbol]),
  ]);
  const head = Number(await rpc("eth_blockNumber", []));
  const rows = [];
  let trades = 0;
  let from = head + 1;
  // The public nodes keep about 10,000 blocks of logs: what lies before is left out, and `fromBlock` says so.
  while (head - from + 1 < Number(flag("blocks", "10000"))) {
    const range = { fromBlock: `0x${(from - 1000).toString(16)}`, toBlock: `0x${(from - 1).toString(16)}` };
    const logs = await rpc("eth_getLogs", [{ ...range, address: SETTLEMENT, topics: [TRADE] }]).catch(() => null);
    if (logs === null) break;
    from -= 1000;
    trades += logs.length;
    for (const l of logs) {
      const word = (i) => l.data.slice(2 + i * 64, 66 + i * 64);
      const [sell, buy] = [0, 1].map((i) => `0x${word(i).slice(24)}`);
      const symbol = symbols.get(buy);
      if (!symbol) continue;
      const decimals = chain.stables[sell];
      const usd = decimals === undefined ? null : Number(BigInt(`0x${word(2)}`)) / 10 ** decimals;
      const bought = Number(BigInt(`0x${word(3)}`)) / 1e18;
      rows.push({
        block: Number(l.blockNumber),
        symbol,
        usd: usd && Math.round(usd * 100) / 100,
        price: usd && Math.round((usd / bought) * 1e4) / 1e4,
        tx: l.transactionHash,
      });
    }
  }
  const time = async (n) => new Date(Number((await rpc("eth_getBlockByNumber", [`0x${n.toString(16)}`, false])).timestamp) * 1000).toISOString();
  rows.sort((a, b) => a.block - b.block);
  report({
    mode,
    chain: flag("chain", "ethereum"),
    fromBlock: from,
    toBlock: head,
    from: await time(from),
    to: await time(head),
    trades,
    stockBuys: rows.length,
    rows,
  });
  console.log(
    `${trades} trades, ${rows.length} buys of tokenized stocks (${rows.filter((r) => r.symbol.endsWith("on")).length} Ondo), blocks ${from} to ${head}`,
  );
}

if (mode === "quotes") await quotes();
else if (mode === "fills") await fills();
else {
  console.error("node scripts/liquidity/measure.mjs quotes|fills [--issuer=xstocks|ondo] [--sample=50] [--usd=100] [--chain=ethereum|bsc] [--out=file.json]");
  process.exit(2);
}
