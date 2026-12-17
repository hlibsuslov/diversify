/**
 * Settings › Advanced: the predicted wait for a number of confirmations per chain, and the deposit age typed in a unit and
 * saved in seconds. Bounds are the server's (SettingsPatch: confirmations 0–200, maxDepositAgeSec a whole number ≥ 60).
 */
import { CHAINS, ChainKey, SettingsPatch } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  ageUnitFor,
  BLOCK_TIME_MS,
  checkConfirmations,
  confirmationEstimate,
  confirmationsForLevel,
  convertAge,
  durationParts,
  parseAge,
  solanaLevel,
  stepConfirmations,
} from "../src/features/settings/advanced-model";

describe("confirmationEstimate", () => {
  it("counts Ethereum blocks at 12 s: 12 → 144 s, 4 → 48 s", () => {
    expect(confirmationEstimate("ethereum", 12)).toEqual({ kind: "seconds", seconds: 144 });
    expect(confirmationEstimate("ethereum", 4)).toEqual({ kind: "seconds", seconds: 48 });
    expect(confirmationEstimate("ethereum", 1)).toEqual({ kind: "seconds", seconds: 12 });
    expect(confirmationEstimate("ethereum", 200)).toEqual({ kind: "seconds", seconds: 2400 });
  });

  it("uses BNB Smart Chain's own block time, not Ethereum's", () => {
    expect(confirmationEstimate("bsc", 15)).toEqual({ kind: "seconds", seconds: 7 });
    expect(confirmationEstimate("bsc", 2)).toEqual({ kind: "underSecond" });
    expect(confirmationEstimate("bsc-testnet", 3)).toEqual({ kind: "seconds", seconds: 1 });
  });

  it("says 0 on a block chain counts in the block the deposit lands in", () => {
    expect(confirmationEstimate("ethereum", 0)).toEqual({ kind: "inBlock" });
    expect(confirmationEstimate("sepolia", 0)).toEqual({ kind: "inBlock" });
  });

  it("reads Solana's number as a commitment level, not a block count", () => {
    expect(confirmationEstimate("solana", 0)).toEqual(confirmationEstimate("solana", 1));
    expect(confirmationEstimate("solana", 2)).toEqual(confirmationEstimate("solana", 50));
    expect(confirmationEstimate("solana", 1)).toEqual({ kind: "seconds", seconds: 1 });
    expect(confirmationEstimate("solana-devnet", 2)).toEqual({ kind: "seconds", seconds: 13 });
  });

  it("gives the simulator no wait and an unreadable number no estimate", () => {
    expect(confirmationEstimate("mock", 5)).toEqual({ kind: "instant" });
    expect(confirmationEstimate("ethereum", Number.NaN)).toEqual({ kind: "unknown" });
    expect(confirmationEstimate("ethereum", 1.5)).toEqual({ kind: "unknown" });
    expect(confirmationEstimate("ethereum", -1)).toEqual({ kind: "unknown" });
    expect(confirmationEstimate("ethereum", 201)).toEqual({ kind: "unknown" });
  });

  it("has a block time for every chain that counts blocks", () => {
    for (const chain of ChainKey.options) if (CHAINS[chain].kind === "evm") expect(BLOCK_TIME_MS[chain], chain).toBeGreaterThan(0);
  });
});

describe("Solana levels", () => {
  it("maps the number the way the engine does", () => {
    expect(solanaLevel(0)).toBe("confirmed");
    expect(solanaLevel(1)).toBe("confirmed");
    expect(solanaLevel(2)).toBe("finalized");
    expect(solanaLevel(32)).toBe("finalized");
  });

  it("keeps the saved number when it already means the chosen level", () => {
    expect(confirmationsForLevel(0, "confirmed")).toBe(0);
    expect(confirmationsForLevel(32, "finalized")).toBe(32);
    expect(confirmationsForLevel(1, "finalized")).toBe(2);
    expect(confirmationsForLevel(32, "confirmed")).toBe(1);
    expect(confirmationsForLevel(Number.NaN, "confirmed")).toBe(1);
  });
});

describe("checkConfirmations", () => {
  it("accepts whole numbers from 0 to 200", () => {
    expect(checkConfirmations("ethereum", "0")).toEqual({ kind: "ok", value: 0 });
    expect(checkConfirmations("ethereum", " 12 ")).toEqual({ kind: "ok", value: 12 });
    expect(checkConfirmations("ethereum", "200")).toEqual({ kind: "ok", value: 200 });
    for (const bad of ["", "201", "-1", "1.5", "1e2", "12 blocks"]) expect(checkConfirmations("ethereum", bad), bad).toEqual({ kind: "range" });
  });

  it("refuses the numbers the server reads back as the default", () => {
    expect(checkConfirmations("ethereum", "3")).toEqual({ kind: "replaced", fallback: 12 });
    expect(checkConfirmations("bsc", "5")).toEqual({ kind: "replaced", fallback: 15 });
    expect(checkConfirmations("sepolia", "3")).toEqual({ kind: "ok", value: 3 });
  });

  it("agrees with the server's schema for every number it accepts", () => {
    for (const n of [0, 1, 12, 200]) expect(SettingsPatch.safeParse({ confirmations: { ethereum: n } }).success).toBe(true);
    expect(SettingsPatch.safeParse({ confirmations: { ethereum: 201 } }).success).toBe(false);
  });

  it("steps inside 0–200 and starts an unreadable value from the default", () => {
    expect(stepConfirmations("ethereum", "12", 1)).toBe("13");
    expect(stepConfirmations("ethereum", "0", -1)).toBe("0");
    expect(stepConfirmations("ethereum", "200", 1)).toBe("200");
    expect(stepConfirmations("ethereum", "abc", 1)).toBe("13");
  });
});

describe("deposit age", () => {
  it("shows a period in the largest unit that holds it exactly", () => {
    expect(ageUnitFor(86_400)).toBe("day");
    expect(ageUnitFor(90_000)).toBe("hour");
    expect(ageUnitFor(900)).toBe("minute");
    expect(ageUnitFor(86_401)).toBe("second");
    expect(ageUnitFor(60)).toBe("minute");
  });

  it("saves the typed period in whole seconds", () => {
    expect(parseAge("24", "hour")).toEqual({ kind: "ok", seconds: 86_400 });
    expect(parseAge("1", "day")).toEqual({ kind: "ok", seconds: 86_400 });
    expect(parseAge("86401", "second")).toEqual({ kind: "ok", seconds: 86_401 });
    expect(parseAge("1", "minute")).toEqual({ kind: "ok", seconds: 60 });
  });

  it("blocks what the server would refuse or could not keep exactly", () => {
    expect(parseAge("", "hour")).toEqual({ kind: "empty" });
    expect(parseAge("59", "second")).toEqual({ kind: "belowMin" });
    expect(parseAge("0", "day")).toEqual({ kind: "belowMin" });
    expect(parseAge("1.5", "hour")).toEqual({ kind: "notWhole" });
    expect(parseAge("1,5", "hour")).toEqual({ kind: "notWhole" });
    expect(parseAge("-60", "second")).toEqual({ kind: "notWhole" });
    expect(parseAge("9".repeat(20), "day")).toEqual({ kind: "tooLarge" });
    const accepted = parseAge("60", "second");
    expect(accepted.kind === "ok" && SettingsPatch.safeParse({ maxDepositAgeSec: accepted.seconds }).success).toBe(true);
    expect(SettingsPatch.safeParse({ maxDepositAgeSec: 59 }).success).toBe(false);
  });

  it("converts between units only when the period stays exact", () => {
    expect(convertAge("86400", "second", "hour")).toBe("24");
    expect(convertAge("24", "hour", "day")).toBe("1");
    expect(convertAge("1", "day", "second")).toBe("86400");
    expect(convertAge("86401", "second", "minute")).toBeNull();
    expect(convertAge("90", "minute", "hour")).toBeNull();
    expect(convertAge("1.5", "hour", "minute")).toBe("1.5");
  });

  it("splits a period into whole parts, without rounding a non-round one", () => {
    expect(durationParts(86_400)).toEqual([{ unit: "day", count: 1 }]);
    expect(durationParts(86_401)).toEqual([
      { unit: "day", count: 1 },
      { unit: "second", count: 1 },
    ]);
    expect(durationParts(144)).toEqual([
      { unit: "minute", count: 2 },
      { unit: "second", count: 24 },
    ]);
    expect(durationParts(0)).toEqual([{ unit: "second", count: 0 }]);
  });
});
