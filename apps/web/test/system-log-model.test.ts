/**
 * Activity › System log: the two filters (level, category) and what an entry's details may show. The category rule is the
 * server's own (`eventCategory` in shared), so the "impossible pair" check is tested against it rather than against itself.
 */
import { eventCategory } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { CATEGORIES, impossiblePair, LEVELS, redactDetails } from "../src/features/activity/system-log-model";

describe("impossiblePair", () => {
  it("never blocks a filter that is off", () => {
    for (const level of [...LEVELS, "all" as const]) expect(impossiblePair(level, "all")).toBeNull();
    for (const category of [...CATEGORIES, "all" as const]) expect(impossiblePair("all", category)).toBeNull();
  });

  it("matches the server's rule: a pair is impossible exactly when no type can produce it", () => {
    const types = ["auth.login", "telegram", "monitor.rpc", "executor.buy", "deposit.detected", "vault.audit", "api-keys.create", "chain.head"];
    for (const level of LEVELS)
      for (const category of CATEGORIES) {
        const possible = types.some((type) => eventCategory(type, level) === category);
        expect(impossiblePair(level, category) === null, `${level} × ${category}`).toBe(possible);
      }
  });

  it("names which Debug caused it", () => {
    expect(impossiblePair("debug", "system")).toBe("debugLevel");
    expect(impossiblePair("warn", "debug")).toBe("debugCategory");
    expect(impossiblePair("debug", "debug")).toBeNull();
    expect(impossiblePair("warn", "system")).toBeNull();
  });
});

describe("redactDetails", () => {
  it("keeps addresses, amounts, chains and transaction signatures", () => {
    const data = {
      chain: "solana",
      wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      token: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
      signature: "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW",
      amountUsd: 12.5,
      attempts: [1, 2],
    };
    expect(redactDetails(data)).toEqual(data);
  });

  it("hides values under secret-sounding keys, at any depth", () => {
    expect(redactDetails({ apiKey: "acr_123", nested: { password: "x", privateKey: "0xabc" }, list: [{ seedPhrase: "a b c" }] })).toEqual({
      apiKey: "••••",
      nested: { password: "••••", privateKey: "••••" },
      list: [{ seedPhrase: "••••" }],
    });
  });

  it("cuts URLs to their host and masks keys in text", () => {
    expect(redactDetails({ url: "https://bsc.example.com/v3/0123456789abcdef", note: "GET https://rpc.example.org/?apikey=s3cr3t failed" })).toEqual({
      url: "bsc.example.com",
      note: "GET rpc.example.org failed",
    });
    expect(redactDetails({ error: "Authorization: Bearer abc.def.ghi" })).toEqual({ error: "Authorization: Bearer ••••" });
    expect(redactDetails({ error: "rejected token=abcd" })).toEqual({ error: "rejected token=••••" });
  });

  it("leaves empty values and null alone", () => {
    expect(redactDetails({ secret: "", apiKey: null, count: 0 })).toEqual({ secret: "", apiKey: null, count: 0 });
  });
});
