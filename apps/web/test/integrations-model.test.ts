/**
 * Settings › Integrations: an AI agent is "used", not "connected", and only when a key was really used; access is counted per
 * key, not given to all; the setup templates never carry a key.
 */
import { MCP_CLIENTS, NO_KEY_BOUNDS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  agentsState,
  KEY_PLACEHOLDER,
  keyRef,
  keysByScope,
  lastUsedKey,
  mcpCommands,
  mcpTemplate,
  needsConfirmation,
} from "../src/features/settings/integrations-model.ts";
import type { ApiKey } from "../src/lib/types.ts";

const key = (over: Partial<ApiKey>): ApiKey => ({
  id: "k",
  name: "k",
  scope: "read",
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: null,
  bounds: NO_KEY_BOUNDS,
  remote: false,
  ...over,
});

describe("agents state", () => {
  it("has nothing to say without keys, and a key alone is not a connection", () => {
    expect(agentsState([])).toEqual({ kind: "none" });
    expect(agentsState([key({ id: "a" }), key({ id: "b", scope: "admin" })])).toEqual({ kind: "unused" });
  });

  it("names the key used last", () => {
    const old = key({ id: "a", name: "Script", lastUsedAt: "2026-01-02T00:00:00.000Z" });
    const recent = key({ id: "b", name: "Claude", lastUsedAt: "2026-01-03T00:00:00.000Z" });
    expect(lastUsedKey([old, recent, key({ id: "c" })])?.name).toBe("Claude");
    expect(agentsState([old, recent])).toEqual({ kind: "used", at: recent.lastUsedAt, by: recent });
  });
});

describe("access by key", () => {
  it("counts each level and leaves out the ones no key has", () => {
    expect(keysByScope([key({ scope: "admin" }), key({ scope: "read" }), key({ scope: "read" })])).toEqual([
      { scope: "read", count: 2 },
      { scope: "admin", count: 1 },
    ]);
    expect(keysByScope([])).toEqual([]);
  });

  it("asks before creating a key that can change things", () => {
    expect(needsConfirmation("read")).toBe(false);
    expect(needsConfirmation("control")).toBe(true);
    expect(needsConfirmation("admin")).toBe(true);
  });

  it("refers to a key by the start of its id", () => {
    expect(keyRef({ id: "3f2a1c9b-0000-4000-8000-000000000000" })).toBe("3f2a1c9b");
  });
});

describe("setup templates", () => {
  it("hold the placeholder, never a key, for every client", () => {
    for (const client of MCP_CLIENTS) {
      const text = mcpTemplate(client, "https://panel.example.org");
      expect(text).toContain(KEY_PLACEHOLDER);
      expect(text).toContain("DIVERSIFY_URL");
      expect(text).toContain("https://panel.example.org");
      expect(text).not.toMatch(/acr_/);
    }
  });

  it("the command itself has nothing to fill in", () => {
    for (const client of MCP_CLIENTS) expect(mcpCommands(client).here).toBe(`diversify agent setup ${client}`);
  });

  it("gives Claude Desktop valid JSON with the server entry", () => {
    const json = JSON.parse(mcpTemplate("claude-desktop", "http://127.0.0.1:8787")) as {
      mcpServers: { diversify: { command: string; env: Record<string, string> } };
    };
    expect(json.mcpServers.diversify.command).toBe("node");
    expect(json.mcpServers.diversify.env.DIVERSIFY_API_KEY).toBe(KEY_PLACEHOLDER);
  });
});
