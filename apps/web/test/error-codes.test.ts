/**
 * The error codes' help page: every code of the catalog has its words in Ukrainian, and every area its heading in both languages.
 */
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "@diversify/shared";
import { ERROR_CODES_UK, errorCodeText } from "../src/features/help/error-code-text.ts";
import { codeFromHash } from "../src/features/help/error-codes-view.tsx";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";

describe("error codes in the panel", () => {
  it("has Ukrainian words for exactly the catalog's codes", () => {
    expect(Object.keys(ERROR_CODES_UK).sort()).toEqual(ERROR_CODES.map((c) => c.code).sort());
    for (const text of Object.values(ERROR_CODES_UK)) {
      expect(text.title.length).toBeGreaterThan(0);
      expect(text.meaning.length).toBeGreaterThan(0);
      expect(text.action.length).toBeGreaterThan(0);
    }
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
