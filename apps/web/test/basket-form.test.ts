/**
 * The basket editor's form model. The payload cases were captured from the expression Save used before the editor was redesigned
 * (stage 04b): a redesign may change how the choices are shown, never what is sent for them.
 */
import { BasketInput, CASH, isMultiChain } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { buildBaskets } from "../src/dev/mock-data.ts";
import {
  basketBase,
  basketPayload,
  initialForm,
  orderedEntries,
  releasedPins,
  sanitizeBasketDraft,
  weightSummary,
  type BasketForm,
} from "../src/features/baskets/basket-form.ts";
import { removeRow, setWeight, splitEqually, togglePin, type WeightRow } from "../src/features/baskets/weight-math.ts";

/** The expression basket-dialog.tsx sent before stage 04b, kept here as the reference. */
const previous = (f: BasketForm) => ({
  name: f.name.trim(),
  chain: f.chain,
  description: f.description.trim(),
  sector: f.sector.trim(),
  items: f.rows.map((r) => ({ token: r.token, weightBps: r.bps, ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}) })),
});

const row = (token: string, bps: number, pinned = 0, alternatives?: string[]): WeightRow => ({ token, bps, pinned, ...(alternatives ? { alternatives } : {}) });

describe("the basket payload", () => {
  it("is the same as before for every seeded basket on one chain, opened and saved unchanged", () => {
    for (const b of buildBaskets().filter((x) => !isMultiChain(x))) {
      const form = initialForm(b, undefined);
      expect(basketPayload(form)).toEqual(previous(form));
      expect(BasketInput.safeParse(basketPayload(form)).success).toBe(true);
    }
  });

  it("keeps the chain of an item on another chain than the basket's, and only of that item", () => {
    const lanes = buildBaskets().filter(isMultiChain);
    expect(lanes.length).toBeGreaterThan(0);
    for (const b of lanes) {
      const payload = basketPayload(initialForm(b, undefined));
      expect(payload.items).toEqual(b.items.map((i) => ({ token: i.token, weightBps: i.weightBps, ...(i.chain && { chain: i.chain }) })));
      expect(payload.items.some((i) => i.chain === undefined)).toBe(true);
      expect(BasketInput.safeParse(payload).success).toBe(true);
    }
  });

  it("the same address on two chains is two items", () => {
    const rows: WeightRow[] = [
      row("0xsame0000000000000000000000000000000000aa", 5000),
      { ...row("0xsame0000000000000000000000000000000000aa", 5000), chain: "bsc" },
    ];
    expect(BasketInput.safeParse(basketPayload({ name: "Twins", chain: "ethereum", sector: "", description: "", rows })).success).toBe(true);
  });

  it("trims the texts, keeps alternatives, leaves pins out", () => {
    const form: BasketForm = {
      name: "  Blue chips ",
      chain: "solana",
      sector: " AI ",
      description: " Two lines\nof text ",
      rows: [row("tokA", 4000, 2, ["tokB"]), row("tokC", 5000, 1, []), row(CASH, 1000)],
    };
    expect(basketPayload(form)).toEqual(previous(form));
    expect(basketPayload(form)).toMatchInlineSnapshot(`
      {
        "chain": "solana",
        "description": "Two lines
      of text",
        "items": [
          {
            "alternatives": [
              "tokB",
            ],
            "token": "tokA",
            "weightBps": 4000,
          },
          {
            "token": "tokC",
            "weightBps": 5000,
          },
          {
            "token": "cash",
            "weightBps": 1000,
          },
        ],
        "name": "Blue chips",
        "sector": "AI",
      }
    `);
  });

  it("twenty assets at 5% each", () => {
    const rows = splitEqually(Array.from({ length: 20 }, (_, i) => row(`0x${(i + 1).toString(16).padStart(40, "0")}`, i === 0 ? 10_000 : 0)));
    const payload = basketPayload({ name: "Twenty", chain: "ethereum", sector: "", description: "", rows });
    expect(payload.items.map((i) => i.weightBps)).toEqual(new Array(20).fill(500));
    expect(BasketInput.safeParse(payload).success).toBe(true);
  });
});

describe("the form a basket editor opens with", () => {
  it("a new basket from the catalog holds that token at 100%", () => {
    expect(initialForm(undefined, { chain: "bsc", token: "0xabc" }).rows).toEqual([row("0xabc", 10_000)]);
  });
  it("a new basket otherwise starts with no rows", () => {
    expect(initialForm(undefined, undefined).rows).toEqual([]);
  });
});

describe("a basket draft", () => {
  const form: BasketForm = { name: "X", chain: "ethereum", sector: "", description: "", rows: [row("a", 6000, 1, ["b"]), row("c", 4000)] };

  it("comes back as it was stored", () => {
    expect(sanitizeBasketDraft(JSON.parse(JSON.stringify(form)))).toEqual(form);
  });

  it("is refused when it can't be a basket", () => {
    expect(sanitizeBasketDraft(null)).toBeNull();
    expect(sanitizeBasketDraft({ ...form, chain: "atlantis" })).toBeNull();
    expect(sanitizeBasketDraft({ ...form, rows: "none" })).toBeNull();
    expect(sanitizeBasketDraft({ ...form, rows: [row("a", 6000), row("c", 3000)] })).toBeNull();
    expect(sanitizeBasketDraft({ ...form, rows: [{ token: "a", bps: "6000", pinned: 0 }, row("c", 4000)] })).toBeNull();
    expect(sanitizeBasketDraft({ ...form, rows: [row("a", 6000.5), row("c", 3999.5)] })).toBeNull();
  });

  it("may hold no rows yet: a new basket with only its name typed", () => {
    expect(sanitizeBasketDraft({ ...form, rows: [] })).toEqual({ ...form, rows: [] });
  });

  it("keeps the chain of a row, and refuses a draft whose row names an unknown chain", () => {
    const lanes: BasketForm = { ...form, rows: [row("a", 6000), { ...row("c", 4000), chain: "solana" }] };
    expect(sanitizeBasketDraft(JSON.parse(JSON.stringify(lanes)))).toEqual(lanes);
    expect(sanitizeBasketDraft({ ...form, rows: [row("a", 6000), { ...row("c", 4000), chain: "atlantis" }] })).toBeNull();
  });

  it("drops unknown fields and fills missing texts", () => {
    expect(sanitizeBasketDraft({ chain: "ethereum", rows: form.rows, secret: "x" })).toEqual({ ...form, name: "" });
  });

  it("is stale once the saved basket changed", () => {
    const b = buildBaskets()[0]!;
    expect(basketBase(b)).toBe(basketBase({ ...b, updatedAt: "2030-01-01T00:00:00.000Z" }));
    expect(basketBase(b)).not.toBe(basketBase({ ...b, name: `${b.name}!` }));
  });
});

describe("pins an edit gave way", () => {
  it("names a pinned row that had to make room, and not the row being set", () => {
    // Both others are pinned: setting the first to 70% takes the room from the pin set longest ago.
    const rows = [row("a", 4000, 0), row("b", 3000, 1), row("c", 3000, 2)];
    const next = setWeight(rows, 0, 7000);
    expect(releasedPins(rows, next)).toEqual(["b"]);
  });

  it("is empty when the free rows made room", () => {
    const rows = [row("a", 4000), row("b", 3000, 1), row("c", 3000)];
    expect(releasedPins(rows, setWeight(rows, 0, 5000))).toEqual([]);
  });

  it("names the pin that takes a removed row's share", () => {
    const rows = togglePin(togglePin([row("a", 3000), row("b", 2000), row("c", 5000)], 0), 1);
    expect(releasedPins(rows, removeRow(rows, 2))).toEqual(["a"]);
  });
});

describe("the weight summary", () => {
  it("adds the pinned shares and counts the rows at 0%", () => {
    expect(weightSummary([row("a", 4500, 1), row("b", 5500), row("c", 0)])).toEqual({ total: 10_000, pinned: 4500, pinnedRows: 1, zeroRows: 1 });
  });

  it("lists the stablecoin share last and keeps each row's index", () => {
    const entries = orderedEntries([row(CASH, 1000), row("a", 9000)]);
    expect(entries.map((e) => [e.row.token, e.i])).toEqual([
      ["a", 1],
      [CASH, 0],
    ]);
  });
});
