import { describe, expect, it } from "vitest";
import type { Placement } from "@diversify/shared";
import { homeOption } from "../src/features/baskets/same-company.tsx";

const placement = (kind: Placement["kind"], options: { chain: string; eligible: boolean | null; symbol: string }[]) =>
  ({ kind, options }) as unknown as Placement;

describe("the same company on the basket's own chain", () => {
  const options = [
    { chain: "bsc", eligible: true, symbol: "SPCXB" },
    { chain: "solana", eligible: false, symbol: "bad" },
    { chain: "solana", eligible: null, symbol: "unmeasured" },
    { chain: "solana", eligible: true, symbol: "SPCXx" },
  ];

  it("is the first token there that passes every rule", () => {
    expect(homeOption(placement("stock", options), "solana")?.symbol).toBe("SPCXx");
  });

  it("is never a guess: nothing unmeasured, nothing for a coin, nothing before the answer", () => {
    expect(homeOption(placement("stock", options.slice(0, 3)), "solana")).toBeUndefined();
    expect(homeOption(placement("crypto", options), "solana")).toBeUndefined();
    expect(homeOption(undefined, "solana")).toBeUndefined();
  });
});
