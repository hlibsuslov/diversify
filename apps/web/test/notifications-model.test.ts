/**
 * Settings › Notifications: the reports are counted from the saved choices (both Settings pages show the same number), every
 * report the engine knows is listed exactly once, and "set up" is told apart from "delivered".
 */
import { TelegramNotifications, type TelegramStatus } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { bareUsername, countReports, deliveryOf, handle, isSummaryTime, recipientOf, REPORTS } from "../src/features/settings/notifications-model.ts";

const ALL_ON = { deposits: true, batches: true, confirmations: true, failures: true, lowGas: true, dailySummary: true, dailySummaryAtUtc: "08:00" };

function status(over: Partial<TelegramStatus>): TelegramStatus {
  return {
    configured: true,
    botUsername: "demo_bot",
    ownerUsername: "owner",
    status: "active",
    boundUserId: "100200300",
    boundUsername: "owner",
    bindExpiresAt: null,
    lastError: null,
    avatar: null,
    avatarBackground: "dark",
    notifications: ALL_ON,
    ...over,
  };
}

describe("the list of reports", () => {
  it("holds every switch of the API once, and nothing else", () => {
    const keys = REPORTS.map((r) => r.key).sort();
    const api = Object.keys(TelegramNotifications.shape)
      .filter((k) => k !== "dailySummaryAtUtc")
      .sort();
    expect(keys).toEqual(api);
  });
});

describe("counting reports", () => {
  it("counts all, some and none", () => {
    expect(countReports(ALL_ON)).toEqual({ on: 6, total: 6 });
    expect(countReports({ ...ALL_ON, confirmations: false, lowGas: false })).toEqual({ on: 4, total: 6 });
    expect(countReports({ ...ALL_ON, deposits: false, batches: false, confirmations: false, failures: false, lowGas: false, dailySummary: false })).toEqual({
      on: 0,
      total: 6,
    });
  });
});

describe("delivery", () => {
  it("is only 'delivering' with a bound chat and no error", () => {
    expect(deliveryOf(status({}))).toBe("delivering");
    expect(deliveryOf(status({ status: "active", boundUserId: null }))).toBe("notBound");
    expect(deliveryOf(status({ status: "waiting_for_start", boundUserId: null }))).toBe("notBound");
    expect(deliveryOf(status({ status: "error", lastError: "401" }))).toBe("failing");
    expect(deliveryOf(status({ status: "off", configured: false }))).toBe("off");
  });
});

describe("who gets the reports", () => {
  const t = ((key: string, vars?: { id: string }) => `${key}:${vars?.id}`) as Parameters<typeof recipientOf>[1];
  it("is the account Telegram named, else its id, and never the one that may bind next", () => {
    expect(recipientOf(status({ ownerUsername: "next_owner" }), t)).toBe("@owner");
    expect(recipientOf(status({ ownerUsername: "next_owner", boundUsername: null }), t)).toBe("settings.telegram.recipientValue:100200300");
    expect(recipientOf(status({ boundUserId: null, boundUsername: null }), t)).toBeNull();
  });
});

describe("usernames and times", () => {
  it("shows one '@' and saves the bare, lower-case name the server keeps", () => {
    expect(handle("owner")).toBe("@owner");
    expect(handle("@owner")).toBe("@owner");
    expect(bareUsername("  @Satoshi_Owner ")).toBe("satoshi_owner");
  });

  it("takes HH:MM in 24 hours only", () => {
    expect(isSummaryTime("08:00")).toBe(true);
    expect(isSummaryTime("23:59")).toBe(true);
    expect(isSummaryTime("24:00")).toBe(false);
    expect(isSummaryTime("8:00")).toBe(false);
    expect(isSummaryTime("")).toBe(false);
  });
});
