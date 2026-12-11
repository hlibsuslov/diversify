import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Strategy, type Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { addressesMessages, CB, COMMANDS, gasNeed, statusMessage, type AddressBlock } from "../../src/notify/telegram-format.ts";
import { callback, configureAndBind, harness, message, OWNER, STRANGER, type Harness } from "./helpers.ts";

const NOW = new Date("2026-12-09T09:00:00Z");
const SOL_ADDR = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";

function block(over: Partial<AddressBlock> = {}): AddressBlock {
  return {
    walletLabel: "Main",
    chainName: "Solana",
    address: SOL_ADDR,
    explorerUrl: `https://solscan.io/account/${SOL_ADDR}`,
    strategies: [{ name: "Stocks <weekly>", enabled: true, basket: "US tech", tokens: 5 }],
    gas: { balance: "0.002", symbol: "SOL", runway: 400, topUp: "0.018", newAccounts: 5 },
    ...over,
  };
}

describe("gas need", () => {
  const SOL = 1_000_000_000n;
  it("Solana needs fees plus one account per new token, doubled when forwarding", () => {
    expect(gasNeed({ solana: true, native: 0n, reserve: 0n, tokens: 5, forwarding: false }).need).toBe(20_000_000n);
    expect(gasNeed({ solana: true, native: 0n, reserve: 0n, tokens: 5, forwarding: true }).need).toBe(35_000_000n);
    expect(gasNeed({ solana: true, native: SOL, reserve: 0n, tokens: 5, forwarding: false }).short).toBe(0n);
  });
  it("never asks for less than the reserve; EVM needs the reserve", () => {
    expect(gasNeed({ solana: true, native: 0n, reserve: 50_000_000n, tokens: 1, forwarding: false }).need).toBe(50_000_000n);
    expect(gasNeed({ solana: false, native: 3n, reserve: 10n, tokens: 9, forwarding: true })).toEqual({ need: 10n, short: 7n });
  });
});

describe("addresses message", () => {
  it("shows name, chain, copyable address, basket, gas with a top-up warning and an explorer link, escaped", () => {
    const [m, ...rest] = addressesMessages([block()], { paper: false }, NOW);
    expect(rest).toHaveLength(0);
    expect(m!.silent).toBe(true);
    expect(m!.text.split("\n")[0]).toBe("<b>📥 Deposit addresses</b>");
    expect(m!.text).toContain("<b>Stocks &lt;weekly&gt;</b> · Solana");
    expect(m!.text).toContain(`<code>${SOL_ADDR}</code>`);
    expect(m!.text).toContain("Buys: US tech · 5 tokens");
    expect(m!.text).toContain("Gas: 0.002 SOL · about 400 swaps");
    expect(m!.text).toContain("⛽ <b>Send ~0.018 SOL here first</b> (fees and 5 new token accounts)");
    expect(m!.text).toContain(`<a href="https://solscan.io/account/${SOL_ADDR}">Explorer</a>`);
    expect(m!.keyboard).toEqual({ inline_keyboard: [[{ text: "Refresh", callback_data: CB.addresses }]] });
  });

  it("says plainly when money sent to an address is not invested, and lists those last", () => {
    const blocks = [
      block({ walletLabel: "Spare", strategies: [], gas: { balance: "0.1", symbol: "ETH", runway: 50, topUp: null, newAccounts: 0 }, chainName: "Ethereum" }),
      block({ strategies: [{ name: "Paused one", enabled: false, basket: "B", tokens: 2 }] }),
      block({ walletLabel: "Live", strategies: [{ name: "Runs", enabled: true, basket: "B", tokens: 2 }] }),
    ];
    const text = addressesMessages(blocks, { paper: false }, NOW)[0]!.text;
    expect(text).toContain("<b>Spare</b> · Ethereum");
    expect(text).toContain("No strategy — money sent here is not invested.");
    expect(text).toContain("Strategy is off — money sent here is not invested</b> until you turn it on.");
    const order = ["<b>Runs</b>", "<b>Paused one</b>", "<b>Spare</b>"].map((t) => text.indexOf(t));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text.slice(order[2])).not.toContain("Send ~");
  });

  it("lists every strategy on a shared address and handles missing gas", () => {
    const text = addressesMessages(
      [
        block({
          strategies: [
            { name: "A", enabled: true, basket: "X → Y", tokens: 3 },
            { name: "B", enabled: false, basket: "Z", tokens: 1 },
          ],
          gas: "unavailable",
        }),
        block({ walletLabel: "Watch", gas: null, explorerUrl: "#address/x" }),
      ],
      { paper: true },
      NOW,
    )[0]!.text;
    expect(text.split("\n")[0]).toBe("<b>📥 Deposit addresses · PAPER</b>");
    expect(text).toContain("Paper mode: buys are simulated");
    expect(text).toContain("Shared by 2 strategies, each takes its share:\n• A → X → Y · 3 tokens\n• B → Z · 1 token (off)");
    expect(text).toContain("Gas: couldn't check right now");
    expect(text).not.toContain("#address/x");
  });

  it("splits long lists into numbered messages under Telegram's limit, never mid-block", () => {
    const blocks = Array.from({ length: 30 }, (_, i) => block({ strategies: [{ name: `Strategy ${i}`, enabled: true, basket: "Basket", tokens: 4 }] }));
    const pages = addressesMessages(blocks, { paper: false }, NOW);
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((p, i) => {
      expect(p.text.length).toBeLessThan(4096);
      expect(p.text.split("\n")[0]).toBe(`<b>📥 Deposit addresses (${i + 1}/${pages.length})</b>`);
      expect(p.text.match(/<code>/g)!.length).toBe(p.text.match(/<\/code>/g)!.length);
    });
    expect(pages.map((p) => p.text.match(/<code>/g)!.length).reduce((a, b) => a + b)).toBe(30);
    expect(pages.at(-1)!.keyboard).toBeDefined();
    expect(pages[0]!.keyboard).toBeUndefined();
  });

  it("has an empty state, a menu command and a button on /status", () => {
    expect(addressesMessages([], { paper: false }, NOW)[0]!.text).toContain("No deposit addresses yet");
    expect(COMMANDS.map((c) => c.command)).toContain("addresses");
    const status = statusMessage({ paper: true, killSwitch: false, vaultUnlocked: true, chains: [], strategies: [], lastBuys: [] }, NOW);
    expect(status.keyboard!.inline_keyboard.flat().map((b) => b.callback_data)).toEqual([CB.statusRefresh, CB.strategies, CB.addresses]);
  });
});

describe("/addresses in the bot", () => {
  let h: Harness;
  beforeEach(async () => {
    h = await harness();
    await configureAndBind(h);
  });
  afterEach(async () => {
    await h.close();
  });

  async function setup(): Promise<{ wallet: Wallet; spare: Wallet }> {
    const wallet = (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
    const spare = (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Spare" })).body;
    const [, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address);
    const basket = await h.call<{ id: string }>("POST", "/api/baskets", {
      name: "Majors",
      chain: "mock",
      items: [
        { token: mBTC, weightBps: 6000 },
        { token: mETH, weightBps: 4000 },
      ],
    });
    const s = await h.call<Strategy>("POST", "/api/strategies", {
      name: "Stack",
      enabled: true,
      walletId: wallet.id,
      percentBps: 5000,
      allocation: { mode: "basket", basketId: basket.body.id },
    });
    expect(s.status, s.raw).toBe(200);
    return { wallet, spare };
  }

  it("leaves mock wallets out, like the admin panel", async () => {
    await setup();
    await h.bot.handleUpdate(message(OWNER, "/addresses"));
    expect(h.tg.sent().at(-1)!.text).toContain("No deposit addresses yet");
  });

  it("lists real-chain addresses with strategy, basket and gas; strangers get nothing", async () => {
    const { wallet, spare } = await setup();
    // Present the mock wallets as Solana ones; balances still come from the mock driver.
    const realList = h.app.store.listWallets.bind(h.app.store);
    vi.spyOn(h.app.store, "listWallets").mockImplementation(() => realList().map((w) => ({ ...w, chain: "solana" as const })));
    vi.spyOn(h.app.chains, "enabled").mockReturnValue(true);
    const mock = h.app.chains.get("mock");
    vi.spyOn(h.app.chains, "get").mockReturnValue(mock);

    await h.bot.handleUpdate(message(STRANGER, "/addresses"));
    expect(h.tg.sent().filter((s) => s.text.includes("Deposit addresses"))).toHaveLength(0);

    await h.bot.handleUpdate(message(OWNER, "/addresses"));
    expect(h.tg.of("sendChatAction").at(-1)).toMatchObject({ action: "typing" });
    const text = h.tg.sent().at(-1)!.text;
    expect(text).toContain("<b>Stack</b> · Solana");
    expect(text).toContain(`<code>${wallet.address}</code>`);
    expect(text).toContain("Buys: Majors · 2 tokens");
    expect(text).toMatch(/Gas: [\d.]+ SOL/);
    expect(text).toContain("<b>Spare</b> · Solana");
    expect(text).toContain(`<code>${spare.address}</code>`);
    expect(text).toContain("No strategy — money sent here is not invested.");

    // The status button edits the status message into the list.
    await h.bot.handleUpdate(callback(OWNER, CB.addresses, 77));
    expect(h.tg.of("answerCallbackQuery").at(-1)).toBeDefined();
    const edit = h.tg.of("editMessageText").at(-1)!;
    expect(edit.message_id).toBe(77);
    expect(String(edit.text)).toContain("<b>Stack</b> · Solana");
  });

  it("registers /addresses in the owner's command menu", async () => {
    const cmds = h.tg.of("setMyCommands").at(-1)!.commands as { command: string }[];
    expect(cmds.map((c) => c.command)).toContain("addresses");
  });
});
