import { describe, expect, it } from "vitest";
import type { Command } from "../src/cli/owner-commands.ts";
import { tableView, when } from "../src/cli/ui/tables.ts";
import { theme, width } from "../src/cli/ui/text.ts";
import { historyView, portfolioView } from "../src/cli/ui/views.ts";

const plain = (lines: string[]) => lines.map((l) => l.replace(/\x1b\[[\d;]*m/g, ""));
const t = theme({});
const USDC = `0x${"c".repeat(40)}`;
const known = { symbol: "«mBTC»", decimals: 8 };
const view = async (name: string, data: object, room = 100) => {
  const lines = await tableView(
    t,
    { name } as Pick<Command, "name">,
    { structuredContent: data } as never,
    room,
    async () => ((_chain: string, asset: string) => (asset === USDC ? undefined : known)) as never,
  );
  for (const l of lines ?? []) expect(width(l), l).toBeLessThanOrEqual(room);
  return lines && plain(lines);
};

const buy = (over = {}) => ({
  id: "e1",
  createdAt: new Date().toISOString(),
  kind: "auto_buy",
  status: "confirmed",
  chain: "ethereum",
  assetIn: "native",
  assetOut: "0xbtc",
  amountIn: "1",
  actualOut: "37000",
  usdValue: 36,
  feeUsd: 0.4,
  mode: "live",
  error: null,
  ...over,
});

describe("the lists a person looks at most", () => {
  it("deposit addresses: every network's whole address, what each is for, and where money would lie idle", async () => {
    const SOL = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
    const BSC = `0x${"2".repeat(40)}`;
    const gas = { low: true, recommendedTopUp: "9000000", recommendedTopUpFormatted: "0.009", symbol: "SOL" };
    const data = {
      strategies: [
        {
          name: "Titans",
          invested: true,
          chain: "solana",
          address: SOL,
          gas,
          paysWith: "pays with USDC, USDT on each of its chains (their native coins are kept for fees, never spent)",
          otherAddresses: [{ chain: "bsc", address: BSC, buysHere: false, gas: null }],
        },
        { name: "Idle", invested: false, chain: "bsc", address: BSC, gas: null, paysWith: "pays with USDT", otherAddresses: [] },
      ],
      notInvested: [{ label: "Spare", chain: "bsc", address: BSC, gas: null }],
    };
    expect(await view("get_deposit_addresses", data)).toEqual([
      "● Titans",
      `  solana    ${SOL}  gas: send 0.009 SOL`,
      `  bsc       ${BSC}  deposits only`,
      "  pays with USDC, USDT on each of its chains",
      "",
      "○ Idle off: money sent here is not invested",
      `  bsc       ${BSC}`,
      "  pays with USDT",
      "",
      "No strategy: money sent here is not invested",
      `  bsc       ${BSC}  Spare`,
    ]);
    // An address is broken, never cut.
    for (const room of [20, 50]) expect((await view("get_deposit_addresses", data, room))!.map((l) => l.trim()).join("")).toContain(SOL);
    expect(await view("get_deposit_addresses", { strategies: [], notInvested: [] })).toEqual(["No deposit address yet."]);
  });
  it("buys: what was got, its cost, test ones marked, and why one failed", async () => {
    const out = (await view("list_executions", {
      total: 9,
      executions: [
        buy(),
        buy({ mode: "paper", status: "failed", actualOut: null, error: "No route\nfor this size", feeUsd: null, usdValue: null }),
        buy({ kind: "withdraw", assetOut: null, amountIn: "150000000", status: "submitted" }),
        buy({ assetOut: USDC, status: "skipped" }),
      ],
    }))!;
    expect(out[1]).toMatch(/✓ +\d\d:\d\d +buy +0\.00037 mBTC +\$36\.00 +\$0\.40 +ethereum$/);
    expect(out[2]).toMatch(/✗ .*mBTC.*test$/);
    expect(out[3]).toMatch(/◌ .*send +1\.5 mBTC/);
    // Decimals that are not known: no amount is made up.
    expect(out[4]).toMatch(/– .*0xcccc…cccc +\$36/);
    expect(out.join("\n")).toContain("No route for this size");
    expect(out.at(-1)).toBe("4 of 9; --limit shows more");
  });
  it("in a narrow window the least important columns go first, the amount stays", async () => {
    const out = (await view("list_executions", { executions: [buy({ mode: "paper" })] }, 48))!;
    expect(out[1]).toContain("0.00037 mBTC");
    expect(out[1]).toContain("test");
    expect(out[0]).not.toContain("Fee");
  });
  it("strategies: on or off, how much of a deposit, when it buys, every network once", async () => {
    const strategy = { name: "Weekly", enabled: true, lifecycle: "active", percentBps: 2500, chain: "ethereum", schedule: { mode: "per_deposit" } };
    const out = (await view("list_strategies", {
      strategies: [
        { ...strategy, lanes: [{ chain: "ethereum" }, { chain: "bsc" }] },
        { ...strategy, name: "Old", enabled: false },
        { ...strategy, name: "Gone", lifecycle: "closed" },
      ],
    }))!;
    expect(out[1]).toMatch(/^● +Weekly +on +25% .*ethereum, bsc$/);
    expect(out[2]).toMatch(/^○ +Old +off/);
    expect(out[3]).toContain("closed");
  });
  it("wallets: an address is never cut, however narrow the window", async () => {
    const address = `0x${"ab".repeat(20)}`;
    const wallets = [
      { label: "Main", chain: "ethereum", address, enabled: true },
      { label: "Spare", chain: "bsc", address, enabled: false },
    ];
    expect((await view("list_wallets", { wallets }))![2]).toMatch(new RegExp(`Spare +bsc +${address} +off`));
    const narrow = (await view("list_wallets", { wallets }, 30))!;
    expect(narrow).toContain("Spare bsc, off");
    expect(narrow.map((l) => l.trim()).join("")).toContain(address);
  });
  it("deposits: the coin by its name, unknown decimals as unknown", async () => {
    const deposit = {
      status: "confirmed",
      detectedAt: "2020-01-02T10:00:00Z",
      chain: "ethereum",
      asset: "native",
      symbol: null,
      decimals: 18,
      amount: "1500000000000000000",
    };
    const out = (await view("list_deposits", {
      deposits: [
        { ...deposit, usdValue: 4500, simulated: false },
        { ...deposit, status: "pending", asset: USDC, symbol: "USDC", decimals: null, usdValue: null, simulated: true },
        { ...deposit, status: "ignored", asset: USDC, usdValue: null },
      ],
    }))!;
    expect(out[1]).toMatch(/✓ +2 Jan 2020 \d\d:\d\d +1\.5 ETH +\$4,?500\.00/);
    expect(out[2]).toMatch(/◌ .*\? USDC .*test$/);
    expect(out[3]).toMatch(/– .*0xcccc…cccc/);
  });
  it("baskets: each token with its share", async () => {
    const out = (await view("list_baskets", {
      baskets: [
        {
          name: "Majors",
          chain: "ethereum",
          items: [
            { token: "0xbtc", weightBps: 6000 },
            { token: "cash", weightBps: 1000 },
            { token: USDC, weightBps: 3000 },
          ],
        },
        { name: "One", chain: "bsc", items: [{ token: "0xbtc", weightBps: 10000 }] },
      ],
    }))!;
    expect(out[0]).toBe("Majors ethereum");
    expect(out[1]).toMatch(/^ {2}mBTC +60% +█{18}$/);
    expect(out[2]).toMatch(/cash +10%/);
    expect(out[3]).toMatch(/0xcccc…cccc +30%/);
    expect(out).toContain("One bsc");
  });
  it("nothing yet is said in words, and any other answer has no table", async () => {
    for (const name of ["list_executions", "list_strategies", "list_wallets", "list_deposits", "list_baskets"])
      expect((await view(name, {}))![0]).toMatch(/yet\.$/);
    expect(await view("get_overview", {})).toBeNull();
  });
  it("a time: only the clock for today, the year when it is another one", () => {
    const now = new Date(2026, 11, 24, 12);
    expect(when(new Date(2026, 11, 24, 9, 5).toISOString(), now)).toBe("09:05");
    expect(when(new Date(2026, 11, 23, 9, 5).toISOString(), now)).toBe("23 Dec 09:05");
    expect(when(new Date(2025, 0, 2, 9, 5).toISOString(), now)).toBe("2 Jan 2025 09:05");
    expect(when("soon", now)).toBe("soon");
  });
});

describe("the portfolio", () => {
  const holding = (symbol: string | null, valueUsd: number | null) => ({ symbol, token: USDC, valueUsd });
  const data = {
    walletsUsd: 240,
    totals: { mode: "paper", investedUsd: 560, currentValueUsd: null },
    strategies: [
      {
        name: "Weekly",
        chain: "mock",
        mode: "paper",
        currentValueUsd: 300,
        pnlUsd: -1.75,
        pnlPct: -0.31,
        holdings: [holding("B", 100), holding("A", 200), holding(null, null)],
      },
      { name: "New", chain: "bsc", mode: "live", currentValueUsd: 5, pnlUsd: 1, pnlPct: 2, holdings: [] },
    ],
  };
  it("the largest first, a price that is not known stays unknown", () => {
    const out = plain(portfolioView(t, data, 100));
    expect(out[0]).toBe("$240.00 in wallets  no price of it bought for $560.00  test money");
    expect(out[2]).toMatch(/^Weekly mock {2}\$300\.00 {2}-\$1\.75 -0\.31% {2}test$/);
    expect(out[3]).toMatch(/A +\$200\.00 +66\.7%/);
    expect(out[4]).toMatch(/B +\$100\.00 +33\.3%/);
    expect(out[5]).toMatch(/no price *$/);
    expect(out.at(-1)).toContain("+2.00%");
  });
  it("fits every window", () => {
    for (const columns of [45, 60, 80, 200]) for (const l of portfolioView(t, data, columns).slice(0, 3)) expect(width(l), l).toBeLessThanOrEqual(columns);
  });
  it("the curve needs two values that are known", () => {
    const series = (values: (number | null)[]) => ({ series: values.map((valueUsd) => ({ valueUsd })) });
    expect(plain(historyView(t, series([null, 5]), "words", 80))).toEqual(["words"]);
    const out = plain(historyView(t, series([10, null, 30]), "words", 80));
    expect(out[0]).toMatch(/^\$10\.00 .+ \$30\.00$/);
    expect(out[1]).toContain("not the profit");
  });
});
