/** Every code of the engine's wait record has words; one the panel doesn't know says nothing of its own, so the reason stands. */
import { describe, expect, it } from "vitest";
import { WaitCode, waitRecord } from "@diversify/shared";
import { waitText } from "../src/features/strategies/wait-text.ts";
import { TRANSLATORS } from "../src/lib/i18n/core.ts";

const figures = { haveUsd: 3, needUsd: 5.8, costUsd: 0.03, costPct: 1, limitPct: 0.5, at: "2027-01-02T10:00:00.000Z" };

describe("waitText", () => {
  for (const code of WaitCode.options.filter((c) => c !== "other"))
    it(`${code}: words in both languages, with and without figures, no hole left`, () => {
      for (const t of [TRANSLATORS.en, TRANSLATORS.uk])
        for (const record of [waitRecord(code, figures), waitRecord(code)])
          for (const of of ["owed", "pot"] as const) {
            const text = waitText(t, record, { of, chain: "bsc" });
            expect(text?.text).toBeTruthy();
            expect(text!.text).not.toMatch(/[{}—]|strategies\./);
          }
    });

  it("says the amount itself only where the record has it", () => {
    expect(waitText(TRANSLATORS.en, waitRecord("size", figures), { of: "owed", chain: "bsc" })).toMatchObject({ saysAmount: true });
    expect(waitText(TRANSLATORS.en, waitRecord("approval", figures), { of: "owed", chain: "bsc" })).toMatchObject({ saysAmount: false });
  });

  it("other, a code from a newer server, or no record: nothing, the engine's reason stands", () => {
    expect(waitText(TRANSLATORS.en, waitRecord("other"), { of: "owed", chain: "bsc" })).toBeNull();
    expect(waitText(TRANSLATORS.en, waitRecord("brand_new" as WaitCode), { of: "owed", chain: "bsc" })).toBeNull();
    expect(waitText(TRANSLATORS.en, undefined, { of: "owed", chain: "bsc" })).toBeNull();
  });
});
