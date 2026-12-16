/** Form drafts kept in the browser: keys, freshness, expiry, damaged records, other tabs, and no secrets. */
import { describe, expect, it } from "vitest";
import { buildStrategies } from "../src/dev/mock-data.ts";
import {
  clearDraft,
  DRAFT_TTL_MS,
  draftKey,
  draftNoticeState,
  draftScope,
  fingerprint,
  freshness,
  pickKnown,
  pruneDrafts,
  readDraft,
  withoutSecrets,
  writeDraft,
  type DraftRecord,
  type DraftStorage,
} from "../src/lib/drafts.ts";
import { draftFromStrategy, emptyDraft } from "../src/features/strategies/strategy-draft.ts";
import { changedFields, changesRouting, sanitizeStrategyDraft, strategyBase } from "../src/features/strategies/strategy-draft-store.ts";

class MemoryStorage implements DraftStorage {
  map = new Map<string, string>();
  full = false;
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full) throw new Error("QuotaExceededError");
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

const NOW = 1_800_000_000_000;
const KEY = draftKey(draftScope("app", "0xAbC"), "strategy", "s_1");
const asText = (raw: unknown) => (typeof raw === "string" ? raw : null);
const record = (over: Partial<DraftRecord<unknown>> = {}): DraftRecord<unknown> => ({ v: 1, base: "b1", savedAt: NOW, tab: "t1", values: "hello", ...over });

describe("draft keys", () => {
  it("are versioned and namespaced by environment, account, kind and id", () => {
    expect(KEY).toBe("diversify-draft:v1:app:0xabc:strategy:s_1");
    expect(draftKey(draftScope("mock", null), "basket", "new")).toBe("diversify-draft:v1:mock:local:basket:new");
  });
  it("another account never reads the same key", () => {
    expect(draftKey(draftScope("app", "0xA"), "basket", "b1")).not.toBe(draftKey(draftScope("app", "0xB"), "basket", "b1"));
  });
});

describe("reading and writing", () => {
  it("reads back what was written", () => {
    const s = new MemoryStorage();
    expect(writeDraft(s, KEY, record(), 0)).toBe("saved");
    expect(readDraft(s, KEY, asText, NOW + 1000)).toEqual(record());
  });

  it("drops damaged, foreign-shaped and refused records", () => {
    const s = new MemoryStorage();
    s.setItem(KEY, "{not json");
    expect(readDraft(s, KEY, asText, NOW)).toBeNull();
    expect(s.getItem(KEY)).toBeNull();
    s.setItem(KEY, JSON.stringify({ v: 2, values: "x" }));
    expect(readDraft(s, KEY, asText, NOW)).toBeNull();
    expect(s.getItem(KEY)).toBeNull();
    writeDraft(s, KEY, record({ values: 42 }), 0);
    expect(readDraft(s, KEY, asText, NOW)).toBeNull();
    expect(s.getItem(KEY)).toBeNull();
  });

  it("expires after the TTL", () => {
    const s = new MemoryStorage();
    writeDraft(s, KEY, record(), 0);
    expect(readDraft(s, KEY, asText, NOW + DRAFT_TTL_MS)).not.toBeNull();
    expect(readDraft(s, KEY, asText, NOW + DRAFT_TTL_MS + 1)).toBeNull();
    expect(s.getItem(KEY)).toBeNull();
  });

  it("says so when the browser refuses to store it", () => {
    const s = new MemoryStorage();
    s.full = true;
    expect(writeDraft(s, KEY, record(), 0)).toBe("failed");
  });

  it("does not overwrite a newer draft from another tab unless told to", () => {
    const s = new MemoryStorage();
    writeDraft(s, KEY, record({ tab: "other", savedAt: NOW + 5 }), 0);
    expect(writeDraft(s, KEY, record({ tab: "mine", savedAt: NOW + 6, values: "mine" }), NOW)).toBe("conflict");
    expect(readDraft(s, KEY, asText, NOW)?.values).toBe("hello");
    // Seen it already: writing over it is fine.
    expect(writeDraft(s, KEY, record({ tab: "mine", savedAt: NOW + 6, values: "mine" }), NOW + 5)).toBe("saved");
    writeDraft(s, KEY, record({ tab: "other", savedAt: NOW + 9 }), 0);
    expect(writeDraft(s, KEY, record({ tab: "mine", savedAt: NOW + 10, values: "forced" }), NOW + 6, true)).toBe("saved");
    expect(readDraft(s, KEY, asText, NOW)?.values).toBe("forced");
  });

  it("clears one and prunes the expired or damaged ones only", () => {
    const s = new MemoryStorage();
    const old = draftKey("app:x", "basket", "old");
    const bad = draftKey("app:x", "basket", "bad");
    writeDraft(s, KEY, record(), 0);
    writeDraft(s, old, record({ savedAt: NOW - DRAFT_TTL_MS - 1 }), 0);
    s.setItem(bad, "garbage");
    s.setItem("diversify-theme", "dark");
    expect(pruneDrafts(s, NOW)).toBe(2);
    expect([...s.map.keys()].sort()).toEqual([KEY, "diversify-theme"].sort());
    clearDraft(s, KEY);
    expect(s.getItem(KEY)).toBeNull();
  });
});

describe("what a draft may hold", () => {
  it("strips fields that look like secrets, at any depth", () => {
    expect(withoutSecrets({ name: "a", password: "p", nested: { privateKey: "k", seedPhrase: "s", ok: 1 }, list: [{ signature: "x", token: "t" }] })).toEqual({
      name: "a",
      nested: { ok: 1 },
      list: [{ token: "t" }],
    });
  });

  it("never writes a secret-looking field", () => {
    const s = new MemoryStorage();
    writeDraft(s, KEY, record({ values: { name: "x", apiKey: "sk-1" } }), 0);
    expect(s.getItem(KEY)).not.toContain("sk-1");
  });

  it("the strategy form holds no field a secret could hide in", () => {
    expect(Object.keys(withoutSecrets(emptyDraft()))).toEqual(Object.keys(emptyDraft()));
  });
});

describe("a strategy draft", () => {
  const strategy = buildStrategies()[0]!;

  it("comes back in the form's shape, unknown fields dropped and wrong kinds defaulted", () => {
    const stored = { ...draftFromStrategy(strategy), percent: 40, extra: "x", triggerTokens: ["0x1", 2] };
    const back = sanitizeStrategyDraft(JSON.parse(JSON.stringify(stored)));
    expect(back).not.toBeNull();
    expect(back && "extra" in back).toBe(false);
    expect(back?.percent).toBe(emptyDraft().percent);
    expect(back?.triggerTokens).toEqual(emptyDraft().triggerTokens);
    expect(back?.name).toBe(strategy.name);
    expect(sanitizeStrategyDraft("nope")).toBeNull();
  });

  it("is fresh against the same saved settings and stale once they change; the switch and the pot do not count", () => {
    const base = strategyBase(strategy);
    expect(freshness({ base }, strategyBase({ ...strategy, enabled: !strategy.enabled }))).toBe("fresh");
    expect(freshness({ base }, strategyBase({ ...strategy, state: { ...strategy.state, potUsd: 999 } }))).toBe("fresh");
    expect(freshness({ base }, strategyBase({ ...strategy, maxFeePct: strategy.maxFeePct + 1 }))).toBe("stale");
  });

  it("lists the fields it changed", () => {
    const from = draftFromStrategy(strategy);
    expect([...changedFields({ ...from, percent: "40", name: "x" }, from)].sort()).toEqual(["name", "percent"]);
  });

  it("tells a draft that moves money (wallet, keep or send, the address) from one that does not", () => {
    const from = draftFromStrategy(strategy);
    expect(changesRouting({ ...from, percent: "40", name: "x", basketId: "b_other" }, from)).toBe(false);
    expect(changesRouting({ ...from, walletId: "w_other" }, from)).toBe(true);
    expect(changesRouting({ ...from, destMode: from.destMode === "hold" ? "forward" : "hold" }, from)).toBe(true);
    expect(changesRouting({ ...from, forwardTo: "0x9f2c41b07e3d5a86c1b0e7f4a2d89c3365e0b1a7" }, from)).toBe(true);
    expect(changesRouting({ ...from, forwardTo: ` ${from.forwardTo} ` }, from)).toBe(false);
  });
});

describe("helpers", () => {
  it("fingerprints ignore key order", () => {
    expect(fingerprint({ a: 1, b: [1, 2] })).toBe(fingerprint({ b: [1, 2], a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });

  it("pickKnown keeps only same-kind fields", () => {
    expect(pickKnown({ a: "", b: 0, c: false, d: [] as string[] }, { a: "x", b: Number.NaN, c: "true", d: ["y"], e: 1 })).toEqual({
      a: "x",
      b: 0,
      c: false,
      d: ["y"],
    });
    expect(pickKnown({ a: "" }, [1])).toBeNull();
  });

  it("the notice: conflict and failure first, then a pending offer, then a restored draft that still differs", () => {
    expect(draftNoticeState("stale", true, "conflict")).toBe("conflict");
    expect(draftNoticeState(null, true, "failed")).toBe("failed");
    expect(draftNoticeState("found", false, "idle")).toBe("found");
    expect(draftNoticeState(null, true, "saved")).toBe("restored");
    expect(draftNoticeState(null, true, "idle")).toBeNull();
    expect(draftNoticeState(null, false, "saved")).toBeNull();
  });
});
