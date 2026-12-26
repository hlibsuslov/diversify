/**
 * What Settings says about itself: a fault only when the data proves it, the worst first; an optional thing that is not set
 * up is a hint; a request without an answer is "couldn't check", never "fine".
 */
import type { ChainStatus, Overview, Settings, TelegramStatus, VaultStatus } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import type { ProviderView } from "../src/hooks/use-providers.ts";
import {
  attentionItems,
  checkedChains,
  type Fetched,
  hintItems,
  pageTones,
  type StatusInput,
  uncheckedPages,
} from "../src/features/settings/settings-status.ts";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";

const got = <T>(data: T): Fetched<T> => ({ state: "ok", data });
const venue = (enabled: boolean) => ({ enabled, minAdvantageBps: 10 });

const settings = (over: Partial<Settings> = {}): Settings =>
  ({
    tradingMode: "paper",
    killSwitch: false,
    globalMaxTradeUsd: 5000,
    globalDailyCapUsd: null,
    venues: { jupiterOrder: venue(false), uniswapApi: venue(false), kyberswap: venue(false) },
    ...over,
  }) as Settings;
const telegram = (status: TelegramStatus["status"]): TelegramStatus => ({ status }) as TelegramStatus;
const vault = (over: Partial<VaultStatus> = {}): VaultStatus => ({
  initialized: true,
  unlocked: true,
  autoUnlock: false,
  hasSeed: true,
  seedBackedUp: true,
  derivedWallets: 1,
  importedWallets: 0,
  ...over,
});
const providers = (items: Partial<ProviderView["items"][number]>[] = [], restartRequired = false): ProviderView => ({ items, restartRequired }) as ProviderView;

const chain = (key: string, over: Partial<ChainStatus> = {}): ChainStatus =>
  ({ key, name: key, kind: "evm", enabled: true, healthy: true, lastCheckedAt: "2026-12-24T00:00:00.000Z", ...over }) as ChainStatus;
const overview = (chains: ChainStatus[] = [chain("ethereum")]): Overview => ({ chains, counts: { strategies: 2, activeStrategies: 1 } }) as Overview;

const input = (over: Partial<StatusInput> = {}): StatusInput => ({
  overview: got(overview()),
  settings: got(settings()),
  telegram: got(telegram("active")),
  keys: got([]),
  providers: got(providers()),
  vault: got(vault()),
  ...over,
});

describe("needs attention", () => {
  it("is empty when nothing is wrong", () => {
    expect(attentionItems(input())).toEqual([]);
    expect(hintItems(input())).toEqual([]);
    expect(uncheckedPages(input())).toEqual([]);
    expect(pageTones(input())).toEqual({});
  });

  it("names a node that failed its last check, and only that: no report yet, a network that is off and a test chain say nothing", () => {
    const chains = [
      chain("ethereum"),
      chain("bsc", { name: "BNB Smart Chain", healthy: false }),
      chain("solana", { healthy: false, lastCheckedAt: null }),
      chain("sepolia", { healthy: false, enabled: false }),
      chain("simulator", { healthy: false, kind: "mock" }),
    ];
    const state = input({ overview: got(overview(chains)) });
    expect(attentionItems(state)).toEqual([
      expect.objectContaining({ id: "node-bsc", severity: "warning", to: "/settings/connections#rpc", params: { chain: "BNB Smart Chain" } }),
    ]);
    expect(checkedChains(overview(chains)).map((c) => c.key)).toEqual(["ethereum", "bsc"]);
    expect(pageTones(state)).toEqual({ connections: "warning" });
    // Without the overview's answer the nodes are unknown: the page is "couldn't check", and nothing is called a fault.
    const unknown = input({ overview: { state: "error" } });
    expect(attentionItems(unknown)).toEqual([]);
    expect(uncheckedPages(unknown)).toEqual(["connections"]);
  });

  it("asks for the Relay key only while transfers between chains are on and there is none", () => {
    const on = { crossChain: { enabled: true, autoLanes: true } } as Partial<Settings>;
    const items = (over: Partial<Settings>, source: "none" | "panel") =>
      attentionItems(input({ settings: got(settings(over)), providers: got(providers([{ id: "relay", source, required: false }])) })).map((i) => i.id);
    expect(items(on, "none")).toEqual(["relay-key"]);
    expect(items(on, "panel")).toEqual([]);
    expect(items({ crossChain: { enabled: true, autoLanes: false } } as Partial<Settings>, "none")).toEqual([]);
    expect(items({ crossChain: { enabled: false, autoLanes: true } } as Partial<Settings>, "none")).toEqual([]);
  });

  it("puts the emergency stop first, whatever else is wrong", () => {
    const items = attentionItems(input({ settings: got(settings({ killSwitch: true, globalDailyCapUsd: 0 })), vault: got(vault({ seedBackedUp: false })) }));
    expect(items.map((i) => i.id)).toEqual(["stop", "zero-limit", "seed"]);
    expect(items[0]).toMatchObject({ severity: "danger", to: "/settings/trading#emergency-stop" });
  });

  it("tells a limit of 0 from no limit, and warns about no limit only when live", () => {
    expect(attentionItems(input({ settings: got(settings({ globalMaxTradeUsd: null })) }))).toEqual([]);
    const live = attentionItems(input({ settings: got(settings({ tradingMode: "live", globalMaxTradeUsd: null })) }));
    expect(live.map((i) => i.id)).toEqual(["live-no-limit"]);
    expect(attentionItems(input({ settings: got(settings({ tradingMode: "live" })) }))).toEqual([]);
  });

  it("counts a venue that is on without its key, and only when both answers are there", () => {
    const s = got(settings({ venues: { jupiterOrder: venue(true), uniswapApi: venue(true), kyberswap: venue(false) } } as Partial<Settings>));
    const p = got(
      providers([
        { id: "jupiter", venue: "jupiterOrder", source: "none" },
        { id: "uniswap", venue: "uniswapApi", source: "panel" },
      ]),
    );
    expect(attentionItems(input({ settings: s, providers: p }))).toMatchObject([{ id: "venue-key", params: { count: 1 }, to: "/settings/buying#venues" }]);
    expect(attentionItems(input({ settings: s, providers: { state: "error" } }))).toEqual([]);
    expect(attentionItems(input({ settings: s, providers: { state: "loading" } }))).toEqual([]);
  });

  it("reports a required connection without a value and a pending restart", () => {
    const p = got(
      providers(
        [
          { id: "rpc:ethereum", required: true, source: "none" },
          { id: "pyth", required: false, source: "none" },
        ],
        true,
      ),
    );
    expect(attentionItems(input({ providers: p })).map((i) => i.id)).toEqual(["provider-missing", "restart"]);
  });

  it("reports a locked vault and a phrase that was never confirmed as written down", () => {
    expect(attentionItems(input({ vault: got(vault({ unlocked: false, seedBackedUp: false })) })).map((i) => i.id)).toEqual(["vault-locked", "seed"]);
    expect(attentionItems(input({ vault: got(vault({ hasSeed: false, seedBackedUp: false })) }))).toEqual([]);
  });
});

describe("hints and unanswered requests", () => {
  it("treats Telegram that is not connected as a hint, and a bot error as a fault", () => {
    const off = input({ telegram: got(telegram("off")) });
    expect(attentionItems(off)).toEqual([]);
    expect(hintItems(off).map((h) => h.id)).toEqual(["telegram-off"]);
    expect(pageTones(off)).toEqual({ notifications: "hint" });
    const broken = input({ telegram: got(telegram("error")) });
    expect(attentionItems(broken).map((i) => i.id)).toEqual(["telegram-error"]);
    expect(hintItems(broken)).toEqual([]);
  });

  it("says couldn't check for a failed request, and nothing yet for one on its way", () => {
    const failed = input({ settings: { state: "error" }, telegram: { state: "error" } });
    expect(attentionItems(failed)).toEqual([]);
    expect(uncheckedPages(failed)).toEqual(["trading", "buying", "crossChain", "deposits", "sources", "notifications"]);
    expect(pageTones(failed).trading).toBe("unchecked");
    expect(uncheckedPages(input({ settings: { state: "loading" } }))).toEqual([]);
  });

  it("marks a page with its worst state: a fault over couldn't check over a hint", () => {
    const tones = pageTones(
      input({ settings: got(settings({ killSwitch: true, globalMaxTradeUsd: 0 })), telegram: got(telegram("off")), providers: { state: "error" } }),
    );
    expect(tones).toEqual({ trading: "danger", notifications: "hint", connections: "unchecked" });
  });

  it("has every text in English and Ukrainian", () => {
    const lookup = (table: object, key: string): unknown =>
      key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), table);
    const all = input({
      settings: got(
        settings({
          tradingMode: "live",
          killSwitch: true,
          globalMaxTradeUsd: 0,
          venues: { jupiterOrder: venue(true), uniswapApi: venue(false), kyberswap: venue(false) },
        } as Partial<Settings>),
      ),
      providers: got(providers([{ venue: "jupiterOrder", source: "none", required: true }], true)),
      vault: got(vault({ unlocked: false, seedBackedUp: false })),
      telegram: got(telegram("error")),
    });
    const keys = [
      ...attentionItems(all).map((i) => i.text),
      ...attentionItems(input({ settings: got(settings({ tradingMode: "live", globalMaxTradeUsd: null })) })).map((i) => i.text),
      ...hintItems(input({ telegram: got(telegram("off")) })).map((i) => i.text),
      ...hintItems(input({ telegram: got(telegram("waiting_for_start")) })).map((i) => i.text),
    ];
    expect(keys.length).toBeGreaterThanOrEqual(10);
    for (const key of keys) {
      expect(typeof lookup(en, key), `${key} (en)`).toBe("string");
      expect(typeof lookup(uk, key), `${key} (uk)`).toBe("string");
    }
  });
});
