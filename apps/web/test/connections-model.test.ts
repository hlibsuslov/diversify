/**
 * What the Connections section sends: the typed lines of an RPC list or a key are checked before the request, and the body
 * says what the server takes (a chain's whole list, [] or null to clear). The URL limits are the server's (ProviderSettingsUpdate).
 */
import { ProviderSettingsUpdate } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { chainOf, hostOf, MAX_KEY, MAX_RPC, parseDraft, saveBody, splitLines } from "../src/features/settings/connections-model.ts";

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
    expect(hostOf("garbage SECRET")).toBe("•••");
  });
});
