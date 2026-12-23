import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client, type ClientOptions } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTools } from "../src/tools.ts";
import { overviewFixture } from "./helpers.ts";

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const whoami = {
  kind: "apikey",
  scope: "read",
  permissions: { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false },
  vaultUnlocked: true,
  tradingMode: "paper",
  killSwitch: false,
};

let api: Server;
beforeAll(async () => {
  api = createServer((req, res) => {
    const body = { "/api/overview": overviewFixture, "/api/whoami": whoami }[req.url ?? ""];
    res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? { error: "not_found", message: "no route" }));
  });
  await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
});
afterAll(() => api.close());

/** The server as a client starts it: a process of its own, talking over stdio. */
async function start(options: ClientOptions) {
  const client = new Client({ name: "test", version: "0" }, options);
  const env = { PATH: process.env.PATH ?? "", DIVERSIFY_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, DIVERSIFY_API_KEY: "k" };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN], env, stderr: "ignore" }));
  return client;
}

describe("both protocol versions over stdio", () => {
  it.each<[string, ClientOptions, string]>([
    ["a client from before 2026", {}, "2025-11-25"],
    ["a current client", { versionNegotiation: { mode: "auto" } }, "2026-07-28"],
  ])("%s sees the key's tools, calls one, and has unknown arguments refused", async (_who, options, version) => {
    const client = await start(options);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(
        createTools()
          .filter((t) => t.scope === "read")
          .map((t) => t.name)
          .sort(),
      );
      expect(tools.every((t) => t.inputSchema.type === "object" && t.inputSchema.additionalProperties === false)).toBe(true);
      expect((await client.callTool({ name: "get_overview", arguments: {} })).structuredContent).toMatchObject({ tradingMode: "paper" });
      const extra = await client.callTool({ name: "get_overview", arguments: { verbose: true } });
      expect(extra.isError).toBe(true);
      expect(extra.structuredContent).toMatchObject({ error: { code: "invalid_arguments", retryable: false } });
    } finally {
      await client.close();
    }
  });
});
