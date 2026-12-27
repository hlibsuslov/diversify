/**
 * The Settings map: one address per setting, every label in both languages, and every address from before the redesign
 * (error fixes, terminal links, bookmarks) still lands on the setting it named.
 */
import { describe, expect, it } from "vitest";
import { legacyTarget, pageOfPath, searchEntries, searchScore, SETTINGS_GROUPS, SETTINGS_PAGES } from "../src/features/settings/settings-map.ts";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";

function lookup(table: object, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), table);
}

describe("settings map", () => {
  it("names every page, description, group and section in English and Ukrainian", () => {
    const keys = [
      ...SETTINGS_GROUPS.map((g) => g.label),
      ...SETTINGS_PAGES.flatMap((p) => [p.label, ...(p.description ? [p.description] : []), ...p.sections.map((s) => s.label)]),
    ];
    for (const key of keys) {
      expect(typeof lookup(en, key), `${key} (en)`).toBe("string");
      expect(typeof lookup(uk, key), `${key} (uk)`).toBe("string");
    }
  });

  it("gives every page one address and every section one id on its page", () => {
    expect(new Set(SETTINGS_PAGES.map((p) => p.to)).size).toBe(SETTINGS_PAGES.length);
    for (const p of SETTINGS_PAGES) expect(new Set(p.sections.map((s) => s.id)).size, p.id).toBe(p.sections.length);
    const entries = searchEntries().map((e) => e.to);
    expect(new Set(entries).size).toBe(entries.length);
  });

  it("finds an entry only by the beginning of its words, its own name first", () => {
    expect(searchScore("rpc", "RPC endpoints", "node вузол", "Networks & keys")).toBe(1);
    expect(searchScore("вуз", "RPC endpoints", "node вузол")).toBeCloseTo(0.7);
    expect(searchScore("keys rpc", "RPC endpoints", "node", "Networks & keys")).toBeCloseTo(0.4);
    // Letters scattered over the words are not a match.
    expect(searchScore("rpc", "Recovery", "seed phrase backup", "Security")).toBe(0);
    expect(searchScore("rpc", "Agents & API keys", "integrations mcp")).toBe(0);
  });

  it("finds the automatic reclaim of Solana account deposits on Mode & limits, in both languages (ADR 0026)", () => {
    const entry = searchEntries().find((e) => e.to === "/settings/trading#rent")!;
    expect(entry.label).toBe("settings.rent.title");
    for (const typed of ["rent", "solana", "reclaim", "застава", "рахунки"])
      expect(searchScore(typed, "Solana account deposits", entry.words), typed).toBeGreaterThan(0);
  });

  it("puts every page but the overview in a group the sidebar shows", () => {
    const groups = new Set(SETTINGS_GROUPS.map((g) => g.id));
    for (const p of SETTINGS_PAGES) {
      if (p.id === "overview") expect(p.group).toBeNull();
      else expect(groups.has(p.group!), p.id).toBe(true);
    }
  });

  it("finds the page of an address, and Security under both of its addresses", () => {
    expect(pageOfPath("/settings")?.id).toBe("overview");
    expect(pageOfPath("/settings/")?.id).toBe("overview");
    expect(pageOfPath("/settings/trading")?.id).toBe("trading");
    expect(pageOfPath("/wallets/security")?.id).toBe("security");
    expect(pageOfPath("/settings/security")?.id).toBe("security");
    expect(pageOfPath("/settings/nope")).toBeNull();
  });
});

describe("addresses from before the redesign", () => {
  it("sends the old Trading sections to the page that holds them now", () => {
    expect(legacyTarget("/settings", "", "#limits")).toBe("/settings/trading#limits");
    expect(legacyTarget("/settings", "", "#trading-mode")).toBe("/settings/trading#trading-mode");
    expect(legacyTarget("/settings", "", "#gas")).toBe("/settings/trading#gas");
    // Account no longer repeats the vault: its old anchor leads to Security.
    expect(legacyTarget("/settings/account", "", "#vault")).toBe("/settings/security#vault-access");
    expect(legacyTarget("/settings/account", "", "#sessions")).toBeNull();
    expect(legacyTarget("/settings", "", "#stock-buying")).toBe("/settings/buying#stock-buying");
    expect(legacyTarget("/settings", "", "#venues")).toBe("/settings/buying#venues");
  });

  it("keeps the query of a cross-chain link: it carries the fee a waiting sum asks for", () => {
    expect(legacyTarget("/settings", "?bridgeFee=1.2&for=40", "#cross-chain")).toBe("/settings/cross-chain?bridgeFee=1.2&for=40#cross-chain");
  });

  it("splits Advanced between Deposits and Data sources", () => {
    expect(legacyTarget("/settings/advanced")).toBe("/settings/deposits");
    expect(legacyTarget("/settings/advanced", "", "#confirmations")).toBe("/settings/deposits#confirmations");
    expect(legacyTarget("/settings/advanced", "", "#test-tools")).toBe("/settings/deposits#test-tools");
    expect(legacyTarget("/settings/advanced", "", "#market-data")).toBe("/settings/sources#market-data");
  });

  it("moves the RPC summary and the two integration cards", () => {
    expect(legacyTarget("/settings/sources", "", "#rpc")).toBe("/settings/connections#rpc");
    expect(legacyTarget("/settings/integrations", "", "#integration-telegram")).toBe("/settings/notifications#telegram");
    expect(legacyTarget("/settings/integrations", "", "#integration-agents")).toBe("/settings/integrations#api-keys");
  });

  it("leaves current addresses alone, a terminal's code link included", () => {
    expect(legacyTarget("/settings")).toBeNull();
    expect(legacyTarget("/settings", "", "#nothing")).toBeNull();
    expect(legacyTarget("/settings/trading", "", "#limits")).toBeNull();
    expect(legacyTarget("/settings/sources", "", "#checkers")).toBeNull();
    expect(legacyTarget("/settings/integrations", "", "#connect=BCDF-GHJK")).toBeNull();
    expect(legacyTarget("/settings/integrations", "", "#api-keys")).toBeNull();
    expect(legacyTarget("/settings/account", "", "#terminal=BCDF-GHJK")).toBeNull();
  });
});
