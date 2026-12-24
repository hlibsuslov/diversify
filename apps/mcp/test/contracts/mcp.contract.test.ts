import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, expect, it } from "vitest";
import { expectContract } from "./snapshot.ts";

const MAIN = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const SCOPES = ["read", "control", "admin", "full"] as const;

/** Just enough of the API for the server to start: whose key it is (the key is the scope's name). Everything else is not there. */
const api = createServer((req, res) => {
  const scope = req.headers.authorization?.replace("Bearer ", "");
  const known = req.url === "/api/whoami";
  res.writeHead(known ? 200 : 404, { "content-type": "application/json" });
  const permissions = { read: true, control: true, manageStrategies: true, trade: true, transfer: false, withdraw: false };
  res.end(
    JSON.stringify(
      known
        ? { kind: "apikey", scope, permissions, vaultUnlocked: true, tradingMode: "paper", killSwitch: false }
        : { error: "not_found", message: "Not found" },
    ),
  );
});
beforeAll(async () => {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
});
afterAll(() => {
  api.close();
});

/** Everything an agent is told by the real command, started with a key of that scope. */
async function surface(scope: (typeof SCOPES)[number]) {
  const client = new Client({ name: "contract", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [MAIN],
      env: { DIVERSIFY_API_KEY: scope, DIVERSIFY_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` },
      stderr: "ignore",
    }),
  );
  try {
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    const { resourceTemplates } = await client.listResourceTemplates();
    const { prompts } = await client.listPrompts();
    return {
      name: client.getServerVersion()?.name,
      capabilities: client.getServerCapabilities(),
      instructions: client.getInstructions(),
      tools,
      resources,
      resourceTemplates,
      prompts,
      promptTexts: await Promise.all(
        prompts.map(async (p) => {
          const args = Object.fromEntries((p.arguments ?? []).map((a) => [a.name, `<${a.name}>`]));
          return { name: p.name, ...(await client.getPrompt({ name: p.name, arguments: args })) };
        }),
      ),
      guide: await client.readResource({ uri: "diversify://guide" }),
      errorCodes: await client.readResource({ uri: "diversify://error-codes" }),
    };
  } finally {
    await client.close();
  }
}

it("the MCP server: tools, resources and prompts for each key scope", async () => {
  const [read, control, admin, full] = await Promise.all(SCOPES.map(surface));
  // A full key sees every tool. The others see fewer of the same ones: only the names are kept for them.
  const definitions = new Map(full!.tools.map((t) => [t.name, t]));
  for (const seen of [read!, control!, admin!]) {
    expect({ ...seen, tools: null }).toEqual({ ...full!, tools: null });
    for (const tool of seen.tools) expect(tool).toEqual(definitions.get(tool.name));
  }
  const names = Object.fromEntries([read!, control!, admin!, full!].map((s, i) => [SCOPES[i], s.tools.map((t) => t.name)]));
  // The order of the tools is part of it: an agent reads the list from the top. A list of names compares in order.
  expectContract("mcp", { toolsByScope: names, ...full! });
}, 30_000); // starts four real processes
