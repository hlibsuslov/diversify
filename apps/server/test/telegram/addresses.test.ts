import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Strategy, Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { CB } from "../../src/notify/telegram-format.ts";
import { addressScreen, COMMANDS, homeScreen, type AddressBlock, gasNeed } from "../../src/notify/telegram-screens.ts";
import { configureAndBind, harness, message, OWNER, panelId, STRANGER, tap, type Harness } from "./helpers.ts";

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

describe("addresses screen", () => {
  const pages = (blocks: AddressBlock[], paper = false) => blocks.map((_, i) => addressScreen(blocks, i, { paper }, NOW));
  const buttons = (s: ReturnType<typeof addressScreen>) => s.keyboard.inline_keyboard.flat();

  it("shows name, chain, copyable address, basket, gas with a top-up warning and an explorer link, escaped", () => {
    const m = addressScreen([block()], 0, { paper: false }, NOW);
    expect(m.text.split("\n")[0]).toBe("<b>📥 Deposit address</b>");
    expect(m.text).toContain("<b>Stocks &lt;weekly&gt;</b> · Solana");
    expect(m.text).toContain(`<code>${SOL_ADDR}</code>`);
    expect(m.text).toContain("Buys: US tech · 5 tokens");
    expect(m.text).toContain("Gas: 0.002 SOL · about 400 swaps");
    expect(m.text).toContain("⛽ <b>Send ~0.018 SOL here first</b> (fees and 5 new token accounts)");
    expect(m.text).toContain(`<a href="https://solscan.io/account/${SOL_ADDR}">Explorer</a>`);
    expect(buttons(m)[0]).toEqual({ text: "Copy the address", copy_text: { text: SOL_ADDR } });
  });

  it("says plainly when money sent to an address is not invested, and lists those last", () => {
    const blocks = [
      block({ walletLabel: "Spare", strategies: [], gas: { balance: "0.1", symbol: "ETH", runway: 50, topUp: null, newAccounts: 0 }, chainName: "Ethereum" }),
      block({ strategies: [{ name: "Paused one", enabled: false, basket: "B", tokens: 2 }] }),
      block({ walletLabel: "Live", strategies: [{ name: "Runs", enabled: true, basket: "B", tokens: 2 }] }),
    ];
    const [runs, paused, spare] = pages(blocks).map((p) => p.text);
    expect(runs).toContain("<b>Runs</b>");
    expect(runs).not.toContain("not invested");
    expect(paused).toContain("<b>Paused one</b>");
    expect(paused).toContain("Strategy is off — money sent here is not invested</b> until you turn it on.");
    expect(spare).toContain("<b>Spare</b> · Ethereum");
    expect(spare).toContain("No strategy — money sent here is not invested.");
    expect(spare).not.toContain("Send ~");
  });

  it("lists every strategy on a shared address and handles missing gas", () => {
    const [shared, watch] = pages(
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
      true,
    ).map((p) => p.text);
    expect(shared!.split("\n")[0]).toBe("<b>📥 Deposit addresses (1/2) · PAPER</b>");
    expect(shared).toContain("Paper mode: buys are simulated");
    expect(shared).toContain("Shared by 2 strategies, each takes its share:\n• A → X → Y · 3 tokens\n• B → Z · 1 token (off)");
    expect(shared).toContain("Gas: couldn't check right now");
    expect(watch).not.toContain("#address/x");
  });

  it("shows one address a page, and an old page number past the end shows the last", () => {
    const blocks = Array.from({ length: 3 }, (_, i) => block({ address: `Addr${i}` }));
    const all = pages(blocks);
    expect(all.map((p) => p.text.match(/<code>.*?<\/code>/g))).toEqual([["<code>Addr0</code>"], ["<code>Addr1</code>"], ["<code>Addr2</code>"]]);
    const turns = all.map((p) =>
      buttons(p)
        .filter((b) => /Next|Previous/.test(b.text))
        .map((b) => b.callback_data),
    );
    expect(turns).toEqual([[CB.addressesPage(1)], [CB.addressesPage(0), CB.addressesPage(2)], [CB.addressesPage(1)]]);
    expect(addressScreen(blocks, 99, { paper: false }, NOW)).toEqual(all[2]);
  });

  it("has an empty state, a menu command and a button on the home screen", () => {
    expect(addressScreen([], 0, { paper: false }, NOW).text).toContain("No deposit addresses yet");
    expect(COMMANDS.map((c) => c.command)).toContain("addresses");
    const today = { deposits: 0, depositsUsd: 0, buys: 0, volumeUsd: 0, feesUsd: 0, failed: 0 };
    const home = homeScreen({ paper: true, killSwitch: false, needs: 0, on: 0, strategies: 0, potUsd: 0, next: null, today }, NOW);
    expect(buttons(home).map((b) => b.callback_data)).toContain(CB.addresses);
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

    // The next address is a page of the same message.
    const panel = panelId(h);
    await tap(h, CB.addressesPage(1));
    expect(h.tg.of("answerCallbackQuery").at(-1)).toBeDefined();
    const next = h.tg.shown().at(-1)!;
    expect(next).toMatchObject({ id: panel, edited: true });
    expect(next.text).toContain("<b>Spare</b> · Solana");
    expect(next.text).toContain(`<code>${spare.address}</code>`);
    expect(next.text).toContain("No strategy — money sent here is not invested.");
  });

  it("registers /addresses in the owner's command menu", async () => {
    const cmds = h.tg.of("setMyCommands").at(-1)!.commands as { command: string }[];
    expect(cmds.map((c) => c.command)).toContain("addresses");
  });
});
