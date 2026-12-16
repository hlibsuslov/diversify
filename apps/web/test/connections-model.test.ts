/**
 * What the Connections section sends: the typed lines of an RPC list or a key are checked before the request, and the body
 * says what the server takes (a chain's whole list, [] or null to clear). The URL limits are the server's (ProviderSettingsUpdate).
 */
import { ProviderSettingsUpdate } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  addEntries,
  chainOf,
  hostOf,
  listChanged,
  MAX_KEY,
  MAX_RPC,
  maskHost,
  maskRpcUrl,
  moveEntry,
  newEntry,
  parseDraft,
  saveBody,
  splitLines,
  testOutcome,
} from "../src/features/settings/connections-model.ts";

describe("lines of an RPC list", () => {
  it("drops blank lines and surrounding spaces, and reads both kinds of line break", () => {
    expect(splitLines("  https://a.example.org  \r\n\n https://b.example.org\n   \n")).toEqual(["https://a.example.org", "https://b.example.org"]);
  });
});

describe("a typed RPC list", () => {
  it("passes https URLs, in order, and http only to a local host", () => {
    expect(parseDraft("rpc", "https://a.example.org/key\nhttp://localhost:8545")).toEqual({
      values: ["https://a.example.org/key", "http://localhost:8545"],
      error: null,
    });
  });

  it("is empty, without an error, when nothing is typed", () => {
    expect(parseDraft("rpc", " \n ")).toEqual({ values: [], error: null });
  });

  it("refuses a URL the server would refuse: another scheme, plain http to a remote host, one that is too short or too long", () => {
    for (const bad of ["ftp://a.example.org", "http://a.example.org", "not a url", "http:/a", `https://a.example.org/${"x".repeat(500)}`])
      expect(parseDraft("rpc", bad).error, bad).toBe("invalidUrl");
    // A good line next to a bad one still fails the list.
    expect(parseDraft("rpc", "https://a.example.org\nnope").error).toBe("invalidUrl");
  });

  it("allows up to the server's five, and refuses a sixth", () => {
    const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://rpc${i}.example.org`).join("\n");
    expect(parseDraft("rpc", urls(MAX_RPC)).error).toBeNull();
    expect(parseDraft("rpc", urls(MAX_RPC + 1)).error).toBe("tooMany");
  });
});

describe("a typed key", () => {
  it("is trimmed and sent whole", () => {
    expect(parseDraft("key", "  jup_abc123  ")).toEqual({ values: ["jup_abc123"], error: null });
  });

  it("is empty when nothing is typed, and refused when longer than the server takes", () => {
    expect(parseDraft("key", "   ")).toEqual({ values: [], error: null });
    expect(parseDraft("key", "k".repeat(MAX_KEY)).error).toBeNull();
    expect(parseDraft("key", "k".repeat(MAX_KEY + 1)).error).toBe("keyTooLong");
  });

  it("refuses the masked value copied from the list, so the dots never replace the real key", () => {
    expect(parseDraft("key", "••••1234").error).toBe("masked");
  });
});

describe("the body of a save", () => {
  it("replaces a chain's whole list, and clears it with an empty one", () => {
    expect(saveBody("rpc:ethereum", ["https://a.example.org"])).toEqual({ rpc: { ethereum: ["https://a.example.org"] } });
    expect(saveBody("rpc:solana", null)).toEqual({ rpc: { solana: [] } });
  });

  it("sets a key by its field, and clears it with null", () => {
    expect(saveBody("jupiter", ["k1"])).toEqual({ jupiterApiKey: "k1" });
    expect(saveBody("pyth", ["k2"])).toEqual({ pythApiKey: "k2" });
    expect(saveBody("coingecko", ["k3"])).toEqual({ coingeckoApiKey: "k3" });
    expect(saveBody("uniswap", ["k4"])).toEqual({ uniswapApiKey: "k4" });
    expect(saveBody("jupiter", null)).toEqual({ jupiterApiKey: null });
  });

  it("is a body the server's schema accepts, and touches nothing else", () => {
    for (const body of [saveBody("rpc:bsc", ["https://a.example.org"]), saveBody("rpc:bsc", null), saveBody("pyth", ["k"]), saveBody("coingecko", null)])
      expect(ProviderSettingsUpdate.safeParse(body).success, JSON.stringify(body)).toBe(true);
    expect(Object.keys(saveBody("jupiter", ["k"]))).toEqual(["jupiterApiKey"]);
  });

  it("refuses a provider it does not know", () => {
    expect(() => saveBody("bing", ["k"])).toThrow("Unknown provider bing");
  });
});

describe("naming what was typed", () => {
  it("reads the chain of an RPC item, and none for a key", () => {
    expect(chainOf("rpc:base")).toBe("base");
    expect(chainOf("jupiter")).toBeNull();
  });

  it("shows only the host of a URL, never a key in its path or query", () => {
    expect(hostOf("https://eth-mainnet.g.alchemy.com/v2/SECRET?apikey=SECRET")).toBe("eth-mainnet.g.alchemy.com");
    expect(hostOf("garbage SECRET")).toBe("••••");
  });

  it("hides a key in the path, the query, the user part or a key-like subdomain, and keeps a plain host whole", () => {
    expect(maskRpcUrl("https://eth-mainnet.g.alchemy.com/v2/SECRET")).toBe("https://eth-mainnet.g.alchemy.com/••••");
    expect(maskRpcUrl("https://rpc.example.org/?apikey=SECRET")).toBe("https://rpc.example.org/••••");
    expect(maskRpcUrl("https://ethereum-rpc.publicnode.com")).toBe("https://ethereum-rpc.publicnode.com");
    expect(maskRpcUrl("https://a1b2c3d4e5f6a7b8c9d0.solana-mainnet.quiknode.pro/x9y8/")).toBe("https://••••.solana-mainnet.quiknode.pro/••••");
    expect(maskRpcUrl("not a url SECRET")).toBe("••••");
    // The server's own mask goes through unchanged.
    expect(maskRpcUrl("https://rpc.example.org/••••")).toBe("https://rpc.example.org/••••");
  });

  it("keeps an ordinary subdomain, and a two-label host", () => {
    expect(maskHost("bsc-dataseed.bnbchain.org")).toBe("bsc-dataseed.bnbchain.org");
    expect(maskHost("mainnet.helius-rpc.com")).toBe("mainnet.helius-rpc.com");
    expect(maskHost("a1b2c3d4e5f6a7b8c9d0.com")).toBe("a1b2c3d4e5f6a7b8c9d0.com");
  });
});

describe("the RPC list editor", () => {
  const list = () => ["https://a.example.org/k1", "https://a.example.org/k2", "https://b.example.org"].map(newEntry);

  it("moves an entry up or down, and leaves the list alone at either end", () => {
    const l = list();
    expect(moveEntry(l, 2, -1).map((e) => e.url)).toEqual([l[0]!.url, l[2]!.url, l[1]!.url]);
    expect(moveEntry(l, 0, 1).map((e) => e.id)).toEqual([l[1]!.id, l[0]!.id, l[2]!.id]);
    expect(moveEntry(l, 0, -1)).toEqual(l);
    expect(moveEntry(l, 2, 1)).toEqual(l);
  });

  it("adds pasted lines at the end with fresh ids, and refuses a bad line, a repeat or a sixth endpoint", () => {
    const l = list();
    const added = addEntries(l, "https://c.example.org\n\nhttps://d.example.org/key");
    expect(added.error).toBeNull();
    expect(added.list.map((e) => e.url).slice(3)).toEqual(["https://c.example.org", "https://d.example.org/key"]);
    expect(new Set(added.list.map((e) => e.id)).size).toBe(5);
    expect(addEntries(l, "https://c.example.org\nnot a url").error).toBe("invalidUrl");
    // Same host, another key: a different endpoint. The very same URL: a repeat.
    expect(addEntries(l, "https://a.example.org/k3").error).toBeNull();
    expect(addEntries(l, "https://a.example.org/k1").error).toBe("duplicate");
    expect(addEntries(l, "https://c.example.org\nhttps://c.example.org").error).toBe("duplicate");
    expect(addEntries(l, "https://c.example.org\nhttps://d.example.org\nhttps://e.example.org").error).toBe("tooMany");
    expect(addEntries(l, "  ")).toEqual({ list: l, error: null });
  });

  it("tells an edited list from the saved one, order included", () => {
    const l = list();
    const saved = l.map((e) => e.url);
    expect(listChanged(saved, l)).toBe(false);
    expect(listChanged(saved, moveEntry(l, 0, 1))).toBe(true);
    expect(listChanged(saved, l.slice(1))).toBe(true);
    expect(listChanged([], [])).toBe(false);
  });
});

describe("what a check found", () => {
  it("reads the server's messages into kinds the panel can name in any language", () => {
    expect(testOutcome(true, "OK")).toBe("ok");
    expect(testOutcome(false, "No answer within 8 s")).toBe("timeout");
    expect(testOutcome(false, "The operation was aborted due to timeout")).toBe("timeout");
    expect(testOutcome(false, "HTTP 401 (the key is refused)")).toBe("auth");
    expect(testOutcome(false, "HTTP 403")).toBe("auth");
    expect(testOutcome(false, "HTTP 429 (rate limited)")).toBe("rateLimited");
    expect(testOutcome(false, "Wrong network: chain id 11155111, expected 1 (Ethereum)")).toBe("wrongNetwork");
    expect(testOutcome(false, "Cannot connect (ECONNREFUSED)")).toBe("unreachable");
    expect(testOutcome(false, "fetch failed")).toBe("unreachable");
    expect(testOutcome(false, "HTTP 500")).toBe("failed");
    expect(testOutcome(false, null)).toBe("failed");
  });
});
