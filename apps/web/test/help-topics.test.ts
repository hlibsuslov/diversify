/**
 * Help pages: every topic has its title, one-line summary and each step in both languages, and Back never leaves the app.
 */
import { describe, expect, it } from "vitest";
import { backTarget, findTopic, HELP_TOPICS, stepKeys, topicText } from "../src/features/help/help-topics.ts";
import { en } from "../src/lib/i18n/en.ts";
import { uk } from "../src/lib/i18n/uk.ts";

function lookup(table: object, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), table);
}

describe("help topics", () => {
  it("has every message of every topic in English and Ukrainian, 3 to 6 steps each", () => {
    for (const topic of HELP_TOPICS) {
      expect(topic.steps).toBeGreaterThanOrEqual(3);
      expect(topic.steps).toBeLessThanOrEqual(6);
      const keys = [topicText(topic, "title"), topicText(topic, "summary"), ...stepKeys(topic)];
      for (const key of keys) {
        expect(typeof lookup(en, key), `${key} (en)`).toBe("string");
        expect(typeof lookup(uk, key), `${key} (uk)`).toBe("string");
      }
      // No step beyond the declared count is left behind in the dictionary.
      expect(lookup(en, `help.topics.${topic.key}.s${topic.steps + 1}`)).toBeUndefined();
    }
  });

  it("finds topics by their route id only", () => {
    expect(findTopic("rpc")?.key).toBe("rpc");
    expect(findTopic("service-keys")?.key).toBe("serviceKeys");
    expect(findTopic("serviceKeys")).toBeUndefined();
    expect(findTopic(undefined)).toBeUndefined();
  });

  it("goes back to the page it was opened from, else to the topic's settings page", () => {
    const rpc = findTopic("rpc");
    expect(backTarget({ from: "/settings/connections#provider-rpc-bsc" }, rpc)).toBe("/settings/connections#provider-rpc-bsc");
    expect(backTarget(null, rpc)).toBe("/settings/connections");
    expect(backTarget({ from: 42 }, findTopic("telegram"))).toBe("/settings/notifications");
    expect(backTarget(null, undefined)).toBe("/settings");
  });

  it("never sends Back off the app or into a help loop", () => {
    const rpc = findTopic("rpc");
    expect(backTarget({ from: "https://evil.example" }, rpc)).toBe("/settings/connections");
    expect(backTarget({ from: "//evil.example/x" }, rpc)).toBe("/settings/connections");
    expect(backTarget({ from: "/help/telegram" }, rpc)).toBe("/settings/connections");
  });
});
