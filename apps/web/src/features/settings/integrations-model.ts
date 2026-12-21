import type { ApiKey, ApiKeyScope } from "@/lib/types";

/**
 * Where the AI-agent integration stands, from what the server knows: keys exist, and when one was last used. A key alone does
 * not mean an agent is connected, and a past use does not mean a session is open now, so the panel says "used", not "online".
 */
export type AgentsState = { kind: "none" } | { kind: "unused" } | { kind: "used"; at: string; by: ApiKey };

export function agentsState(keys: readonly ApiKey[]): AgentsState {
  if (keys.length === 0) return { kind: "none" };
  const last = lastUsedKey(keys);
  return last?.lastUsedAt ? { kind: "used", at: last.lastUsedAt, by: last } : { kind: "unused" };
}

/** The key used most recently, or null when none has been used. */
export function lastUsedKey(keys: readonly ApiKey[]): ApiKey | null {
  return keys.reduce<ApiKey | null>((latest, k) => (k.lastUsedAt && (!latest?.lastUsedAt || k.lastUsedAt > latest.lastUsedAt) ? k : latest), null);
}

/** How many keys hold each access level, lowest first, leaving out levels no key has (two keys are not "Admin" because one is). */
export function keysByScope(keys: readonly ApiKey[]): { scope: ApiKeyScope; count: number }[] {
  const order: ApiKeyScope[] = ["read", "control", "admin", "full"];
  return order.map((scope) => ({ scope, count: keys.filter((k) => k.scope === scope).length })).filter((s) => s.count > 0);
}

/** Levels above Read change what the engine does, so creating such a key asks first. */
export const needsConfirmation = (scope: ApiKeyScope) => scope !== "read";

/** A short, safe reference to a key: the start of its id (never anything of the secret). */
export const keyRef = (k: Pick<ApiKey, "id">) => k.id.replace(/-/g, "").slice(0, 8);

export type McpClient = "claude-code" | "claude-desktop";

/** Stands where the key goes. The panel never puts a real key into a command: it would end up in the shell history. */
export const KEY_PLACEHOLDER = "<your key>";
export const PATH_PLACEHOLDER = "/path/to/diversify/apps/mcp/src/main.ts";

/**
 * The setup for each client, as apps/mcp/README.md documents it. Only a template: the key is always the placeholder, so copying
 * it can leak nothing and never creates a key.
 */
export function mcpTemplate(client: McpClient, url: string): string {
  if (client === "claude-code") {
    return `claude mcp add diversify \\\n  --env DIVERSIFY_URL=${url} \\\n  --env DIVERSIFY_API_KEY=${KEY_PLACEHOLDER} \\\n  -- node ${PATH_PLACEHOLDER}`;
  }
  return JSON.stringify(
    { mcpServers: { diversify: { command: "node", args: [PATH_PLACEHOLDER], env: { DIVERSIFY_URL: url, DIVERSIFY_API_KEY: KEY_PLACEHOLDER } } } },
    null,
    2,
  );
}
