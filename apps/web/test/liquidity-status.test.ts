/** The panel's words for liquidity statuses: the same as the shared English, translated in full, and the KYIVx case. */
import { LIQUIDITY_STATUS_KEYS, LIQUIDITY_STATUS_TEXT } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { attentionAdvice, OPENS_BASKET, statusWords } from "../src/components/common/liquidity-status-words.ts";
import { TRANSLATORS } from "../src/lib/i18n/core.ts";

const t = TRANSLATORS.en;

describe("liquidity status words", () => {
  it("the English translations are the shared words", () => {
    for (const key of LIQUIDITY_STATUS_KEYS) {
      const w = statusWords(key, t, "solana");
      const e = LIQUIDITY_STATUS_TEXT[key];
      expect(w.label).toBe(e.label);
      expect(w.meaning).toBe(e.meaning.replace("{chain}", "Solana"));
      expect(w.todo).toBe(e.todo);
    }
  });

  it("Ukrainian has every status, with the chain in place", () => {
    for (const key of LIQUIDITY_STATUS_KEYS) {
      const w = statusWords(key, TRANSLATORS.uk, "solana");
      expect(w.label).not.toContain("liquidity.status");
      expect(w.meaning).not.toContain("{chain}");
    }
  });

  it("KYIVx with no route on Solana: says there is no market there at once and opens the basket", () => {
    const advice = attentionAdvice([{ token: "KYIVx", state: "no_route", hold: { code: "no_route" } }], () => "solana", t);
    expect(advice).toHaveLength(1);
    expect(advice[0]?.meaning).toBe("Nobody trades this token on Solana: no venue quotes a buy.");
    expect(advice[0]?.todo).toBe("Pick another issuer or chain for it, or remove it from the basket.");
    expect(OPENS_BASKET.has(advice[0]?.action ?? "none")).toBe(true);
  });

  it("normal waiting adds no advice; tokens on different chains don't name one", () => {
    expect(
      attentionAdvice(
        [
          { token: "a", state: "awaiting_session" },
          { token: "b", state: "accumulating" },
        ],
        () => "solana",
        t,
      ),
    ).toEqual([]);
    const advice = attentionAdvice(
      [
        { token: "a", state: "no_route", hold: { code: "no_route" } },
        { token: "b", state: "no_route", hold: { code: "not_tradable" } },
      ],
      (token) => (token === "a" ? "solana" : "bsc"),
      t,
    );
    expect(advice).toHaveLength(1);
    expect(advice[0]?.meaning).toBe("Nobody trades this token on this chain: no venue quotes a buy.");
  });

  it("a refused quote in the same group gets its own line and doesn't open the basket", () => {
    const advice = attentionAdvice(
      [
        { token: "a", state: "no_route", hold: { code: "no_route" } },
        { token: "b", state: "no_route", hold: { code: "quote_rejected" } },
      ],
      () => "solana",
      t,
    );
    expect(advice.map((a) => a.key)).toEqual(["no_market", "venue_refused"]);
    expect(OPENS_BASKET.has(advice[1]?.action ?? "none")).toBe(false);
  });
});
