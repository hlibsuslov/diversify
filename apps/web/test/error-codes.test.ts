/**
 * The error codes' help page: every code of the catalog has its words in Ukrainian, and every area its heading in both languages.
 */
import { describe, expect, it } from "vitest";
import { ERROR_CODES, FIX_TEXT, FixSetting } from "@diversify/shared";
import { ERROR_CODES_UK, FIX_TEXT_UK, errorCodeText, localValue } from "../src/features/help/error-code-text.ts";
import { codeFromHash } from "../src/features/help/error-codes-view.tsx";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";
import { suggestedSetting } from "../src/features/strategies/suggested-setting.ts";

describe("error codes in the panel", () => {
  it("has Ukrainian words for exactly the catalog's codes", () => {
    expect(Object.keys(ERROR_CODES_UK).sort()).toEqual(ERROR_CODES.map((c) => c.code).sort());
    for (const text of Object.values(ERROR_CODES_UK)) {
      expect(text.title.length).toBeGreaterThan(0);
      expect(text.meaning.length).toBeGreaterThan(0);
      expect(text.action.length).toBeGreaterThan(0);
    }
  });

  it("has the same notes and the same filled-in value in both languages", () => {
    for (const c of ERROR_CODES) expect(ERROR_CODES_UK[c.code]!.notes?.length ?? 0, c.code).toBe(c.notes.length);
    for (const [id, text] of Object.entries(FIX_TEXT))
      expect(FIX_TEXT_UK[id as keyof typeof FIX_TEXT].tradeoff.includes("{value}"), id).toBe(text.tradeoff.includes("{value}"));
  });

  it("names every area in both languages", () => {
    const areas = new Set(ERROR_CODES.map((c) => c.code.split("-")[1] as string));
    for (const area of areas) {
      expect(typeof (en.help.errors.areas as Record<string, string>)[area], area).toBe("string");
      expect(typeof (uk.help.errors.areas as Record<string, string>)[area], area).toBe("string");
    }
  });

  it("reads English from the catalog and an unknown code as DVF-GEN-000", () => {
    expect(errorCodeText("DVF-BUY-001", "en").title).toBe("No route for this token");
    expect(errorCodeText("DVF-BUY-001", "uk").title).toBe("Немає маршруту для токена");
    expect(errorCodeText("DVF-NOPE-1", "uk").title).toBe(ERROR_CODES_UK["DVF-GEN-000"]?.title);
  });

  it("reads the code from the URL's hash, and a malformed hash marks nothing instead of throwing", () => {
    expect(codeFromHash("#DVF-BUY-004")).toBe("DVF-BUY-004");
    expect(codeFromHash("")).toBe("");
    expect(codeFromHash("#%E0")).toBe("");
  });
});

describe("a suggestion's link into a strategy's settings", () => {
  const strategy = {
    slippageBps: 100,
    retryMinutes: 30,
    maxPriceImpactBps: 300,
    maxFeePct: 2,
    maxTradeUsd: null,
    minTradeUsd: null,
    dailyCapUsd: null,
    minLiquidityUsd: 50_000,
    stockRules: { maxPremiumPct: 2, maxLastClosePremiumPct: null },
  } as unknown as Parameters<typeof suggestedSetting>[1];
  const read = (q: string) => suggestedSetting(new URLSearchParams(q), strategy);

  it("fills the form's own unit, in the section that holds the field", () => {
    expect(read("set=slippageBps&value=150")).toMatchObject({ draftField: "slippagePct", section: "protection", value: "1.5", text: "1.5%", from: "1%" });
    expect(read("set=stockRules.maxPremiumPct&value=5")).toMatchObject({ draftField: "stockPremium", section: "timing", value: "5" });
    expect(read("set=maxTradeUsd&value=90")).toMatchObject({ draftField: "maxTradeUsd", section: "limits", value: "90", text: "$90", from: null });
    for (const field of FixSetting.options) expect(read(`set=${field}`), field).toMatchObject({ value: null });
  });

  it("the retry time opens filled in, a protection mode only opens; minutes are said in the panel's language", () => {
    expect(read("set=retryMinutes&value=60")).toMatchObject({ draftField: "retryMinutes", section: "protection", value: "60", text: "60 min", from: "30 min" });
    expect(read("set=protectionMode&value=60")).toMatchObject({ section: "protection", value: null });
    expect(localValue("60 min", "uk")).toBe("60 хв");
    expect(localValue("5%", "uk")).toBe("5%");
  });

  it("a crafted link fills in no value a suggestion would never name; the setting still opens", () => {
    for (const q of ["set=slippageBps&value=5000", "set=stockRules.maxPremiumPct&value=50", "set=minLiquidityUsd&value=1", "set=dailyCapUsd&value=999999"])
      expect(read(q), q).toMatchObject({ value: null, text: null });
  });

  it("opens nothing for a field that is not a limit, and fills nothing that is not a plain number", () => {
    for (const q of ["", "set=walletId&value=x", "set=destination&value=0xabc", "set=percentBps&value=1", "set=__proto__&value=1"])
      expect(read(q), q).toBeNull();
    for (const v of ["abc", "-5", "1e9", "0", "%20", "NaN"]) expect(read(`set=slippageBps&value=${v}`)?.value, v).toBeNull();
    expect(read("set=pricingPolicy&value=5")?.value).toBeNull();
  });
});
