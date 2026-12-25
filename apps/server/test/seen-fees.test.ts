import { describe, expect, it } from "vitest";
import type { ChainDriver } from "../src/chains/types.ts";
import type { SeenFee } from "../src/db/store.ts";
import { checkFee } from "../src/engine/buy-checks.ts";
import { buyFee } from "../src/engine/fees.ts";
import type { PriceService } from "../src/engine/prices.ts";
import { FEE_REFUSED_FOR_MS, FEE_SEEN_FOR_MS, plannedSwapFee } from "../src/engine/seen-fees.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const paid = (fee: bigint, agoMs = MIN, level: SeenFee["level"] = "economy"): SeenFee => ({ fee, level, at: NOW - agoMs, paid: true, refused: false });
const refused = (fee: bigint, agoMs = MIN): SeenFee => ({ fee, level: "economy", at: NOW - agoMs, paid: false, refused: true });
const plan = (estimate: bigint, seen: SeenFee[]) => plannedSwapFee(estimate, seen, "economy", NOW);

describe("the swap fee a plan counts (plannedSwapFee)", () => {
  // Read on 2026-12-24: the estimate (SOL/USDC route) 6,347 lamports, 15,000 when that market is hot; stock swaps paid 5,005 and 5,023.
  it("is the estimate while fewer than three swaps were paid", () => {
    expect(plan(15_000n, [])).toBe(15_000n);
    expect(plan(15_000n, [paid(5_005n), paid(5_023n)])).toBe(15_000n);
  });

  it("is the dearest of three paid swaps with a quarter of room, where that is below the estimate", () => {
    expect(plan(15_000n, [paid(5_005n), paid(5_023n), paid(5_005n)])).toBe(6_279n);
    expect(plan(6_347n, [paid(5_005n), paid(5_023n), paid(5_005n)])).toBe(6_279n);
  });

  it("is never below the estimate because one swap was cheap: a dear one among them brings the estimate back", () => {
    expect(plan(6_347n, [paid(5_005n), paid(5_005n), paid(5_005n), paid(15_000n)])).toBe(6_347n);
  });

  it("holds a fee the limit refused for an hour, above the estimate too, then falls back to the estimate", () => {
    const seen = [paid(5_005n), paid(5_005n), paid(5_005n), refused(215_000n)];
    expect(plan(7_000n, seen)).toBe(268_750n);
    const later = seen.map((s) => (s.refused ? { ...s, at: NOW - FEE_REFUSED_FOR_MS - 1 } : s));
    // Still the dearest seen: the cheap swaps before it no longer lower the plan.
    expect(plan(7_000n, later)).toBe(7_000n);
  });

  it("holds a refused fee though nothing was ever paid", () => {
    expect(plan(7_000n, [refused(215_000n)])).toBe(268_750n);
  });

  it("forgets what is older than six hours, and what another fee level paid", () => {
    const old = [paid(5_005n, FEE_SEEN_FOR_MS + 1), paid(5_005n), paid(5_005n)];
    expect(plan(15_000n, old)).toBe(15_000n);
    expect(plan(15_000n, [paid(5_005n, MIN, "fast"), paid(5_005n), paid(5_005n)])).toBe(15_000n);
  });

  it("counts neither a swap that is still open nor a fee of nothing", () => {
    const open: SeenFee = { fee: 5_005n, level: "economy", at: NOW, paid: false, refused: false };
    expect(plan(15_000n, [open, paid(5_005n), paid(5_005n)])).toBe(15_000n);
    expect(plan(15_000n, [paid(0n), paid(0n), paid(0n)])).toBe(15_000n);
  });

  it("never plans below a paid fee, whatever is seen (property)", () => {
    let x = 7;
    const next = (n: number) => {
      x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
      return x % n;
    };
    for (let run = 0; run < 500; run++) {
      const seen = Array.from({ length: next(8) }, () =>
        next(4) === 0 ? refused(BigInt(5_000 + next(300_000)), next(8) * 3_600_000) : paid(BigInt(5_000 + next(30_000)), next(8) * 3_600_000),
      );
      const estimate = BigInt(5_000 + next(20_000));
      const fee = plan(estimate, seen);
      const counted = seen.filter((s) => NOW - s.at < FEE_SEEN_FOR_MS);
      // At least what any swap seen in the window cost, or the estimate: never a number below both.
      const floor = counted.reduce((m, s) => (s.fee < m ? s.fee : m), estimate);
      expect(fee >= floor).toBe(true);
      for (const s of counted.filter((r) => r.refused && NOW - r.at < FEE_REFUSED_FOR_MS)) expect(fee > s.fee).toBe(true);
    }
  });
});

describe("buyFee with what was seen, and with the built swap's own fee", () => {
  const solana = (estimate: () => Promise<bigint>) => ({ estimateSwapFee: estimate, estimateDeliveryFee: async () => 5_000n }) as unknown as ChainDriver;
  const cheap = [paid(5_005n), paid(5_005n), paid(5_005n)].map((s) => ({ ...s, at: Date.now() - MIN }));

  it("plans a forwarded buy with the seen swap fee and the send", async () => {
    const d = solana(async () => 15_000n);
    expect(await buyFee(d, "economy", "usdc", { vault: false, transfers: 1 })).toBe(20_000n);
    expect(await buyFee(d, "economy", "usdc", { vault: false, transfers: 1, seen: cheap })).toBe(11_257n);
  });

  it("takes the built swap's fee in place of the planned one, and asks for no estimate then", async () => {
    const down = solana(async () => {
      throw new Error("Jupiter is down");
    });
    expect(await buyFee(down, "economy", "usdc", { vault: false, transfers: 1, swapFee: 215_000n, seen: cheap })).toBe(220_000n);
    // A conversion's second swap is still planned: with no estimate the fee is unknown, never zero.
    await expect(buyFee(down, "economy", "usdc", { vault: false, swaps: 2, swapFee: 215_000n })).rejects.toThrow("Jupiter is down");
    expect(
      await buyFee(
        solana(async () => 15_000n),
        "economy",
        "usdc",
        { vault: false, swaps: 2, swapFee: 215_000n },
      ),
    ).toBe(230_000n);
  });

  it("a fill the maker pays for costs the send and what was paid before, not nothing by mistake", async () => {
    const prices = { valueUsd: async (_c: string, _a: string, amount: bigint) => (Number(amount) / 1e9) * 60 } as unknown as PriceService;
    const check = (usdIn: number, paidBefore: bigint) =>
      checkFee(
        { prices },
        {
          chain: "solana",
          driver: solana(async () => 15_000n),
          level: "economy",
          assetIn: "usdc",
          vault: false,
          transfers: 1,
          swapFee: 0n,
          paid: paidBefore,
          maxFeePct: 1,
          usdIn,
        },
      );
    expect((await check(0.05, 0n)).fee).toBe(5_000n);
    expect((await check(0.05, 0n)).ok).toBe(true);
    const over = await check(0.05, 5_000n);
    expect(over.ok).toBe(false);
    expect(!over.ok && over.code).toBe("fee_limit");
  });
});
