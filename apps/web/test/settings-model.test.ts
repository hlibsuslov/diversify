/**
 * Settings › Trading: what a global limit field means as typed (blank = none, 0 = every buy stops, as engine/limits.ts reads
 * it), how a venue's permission and its key are told apart, and which link clicks the unsaved-changes guard holds back.
 */
import { SettingsPatch } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { leaveTarget, usdLimitState, usdLimitValue, venueState } from "../src/features/settings/settings-model.ts";

describe("a global USD limit as typed", () => {
  it("reads blank as no limit and sends null", () => {
    expect(usdLimitState("")).toEqual({ kind: "none" });
    expect(usdLimitState("   ")).toEqual({ kind: "none" });
    expect(usdLimitValue("")).toBeNull();
  });

  it("keeps 0 apart from blank: it is a limit that stops every buy", () => {
    expect(usdLimitState("0")).toEqual({ kind: "zero" });
    expect(usdLimitState("0.00")).toEqual({ kind: "zero" });
    expect(usdLimitValue("0")).toBe(0);
  });

  it("reads an amount with either decimal mark, unchanged in precision", () => {
    expect(usdLimitValue("5000")).toBe(5000);
    expect(usdLimitValue("12,5")).toBe(12.5);
    expect(usdLimitValue("0.015")).toBe(0.015);
  });

  it("refuses negatives and text before anything is sent", () => {
    expect(usdLimitValue("-1")).toBe("invalid");
    expect(usdLimitValue("abc")).toBe("invalid");
  });

  it("sends only what the server's schema takes", () => {
    for (const typed of ["", "0", "250.75"]) {
      const value = usdLimitValue(typed);
      expect(SettingsPatch.safeParse({ globalMaxTradeUsd: value, globalDailyCapUsd: value }).success).toBe(true);
    }
  });
});

describe("a venue's state", () => {
  it("is off whatever its key, when the owner has not allowed it", () => {
    expect(venueState(false, "missing")).toBe("off");
    expect(venueState(false, "set")).toBe("off");
  });

  it("is allowed but waiting when its key is missing, and never guesses when the key state is unknown", () => {
    expect(venueState(true, "missing")).toBe("onWaitingForKey");
    expect(venueState(true, "set")).toBe("on");
    expect(venueState(true, "notNeeded")).toBe("on");
    expect(venueState(true, "unknown")).toBe("on");
  });
});

describe("the unsaved-changes guard", () => {
  const here = "https://panel.example.org/settings?x=1";

  it("holds back a link to another page of the app", () => {
    expect(leaveTarget({ href: "/strategies" }, here)).toBe("/strategies");
    expect(leaveTarget({ href: "https://panel.example.org/settings/connections#provider-uniswap" }, here)).toBe("/settings/connections#provider-uniswap");
  });

  it("lets through the same page, another site, a new tab and a download", () => {
    expect(leaveTarget({ href: "/settings?x=1#venues" }, here)).toBeNull();
    expect(leaveTarget({ href: "https://developers.uniswap.org/dashboard" }, here)).toBeNull();
    expect(leaveTarget({ href: "/wallets", target: "_blank" }, here)).toBeNull();
    expect(leaveTarget({ href: "/export.csv", download: true }, here)).toBeNull();
  });
});
