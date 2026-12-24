#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { ConfigError, createClient, isInsecureRemote, loadConfig, loadUrl } from "./client.ts";
import { McpHttpServer } from "./http.ts";
import { parseMode, USAGE, type HttpOptions } from "./options.ts";
import { readScope } from "./scope.ts";
import { createMcpServer, logLine } from "./server.ts";
import { DrainingStdioTransport } from "./transport.ts";

// stdout carries the MCP protocol: all diagnostics go to stderr.
const say = (message: string) => process.stderr.write(`diversify-mcp: ${message}\n`);

function warnAbout({ baseUrl, deprecatedEnv }: { baseUrl: string; deprecatedEnv: string[] }): void {
  for (const line of deprecatedEnv) say(`warning: ${line}`);
  if (isInsecureRemote(baseUrl)) say(`warning: ${baseUrl} is plain http on a non-local host, so the API key travels unencrypted. Use https.`);
}

async function overStdio(): Promise<void> {
  const config = loadConfig(process.env);
  warnAbout(config);
  const api = createClient(config);
  // Read tools only until the key's scope is known; get_permissions reads it again later if the server was not up yet.
  const scope = await readScope(api);
  if (scope === null) say("warning: could not read this key's scope yet; only read tools are listed until get_permissions succeeds.");
  // The client's first message picks the protocol: 2026-07-28, or 2025-11-25 and older (docs/design/mcp.md).
  serveStdio(() => createMcpServer(api, scope ?? "read").server, {
    transport: new DrainingStdioTransport(),
    onerror: (error) => process.stderr.write(logLine(error)),
  });
  say(`ready, talking to ${config.baseUrl}${scope ? ` with a ${scope} key` : ""}`);
}

async function overHttp(options: HttpOptions): Promise<void> {
  const config = loadUrl(process.env);
  warnAbout(config);
  if (process.env.DIVERSIFY_API_KEY ?? process.env.ACCRUE_API_KEY)
    say("warning: the API key in the environment is not used over HTTP: every client sends its own. Take it out.");
  if (options.remote) say(`WARNING: ${options.host} can be reached from other machines, and API keys travel unencrypted over plain http. Put TLS in front.`);
  const server = new McpHttpServer(config.baseUrl, options);
  const url = await server.listen().catch((error: Error) => {
    throw new ConfigError(`cannot listen on ${options.host}:${options.port}: ${error.message}`);
  });
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      // The second one means now.
      if (stopping) process.exit(1);
      stopping = true;
      say("stopping: finishing the calls at work");
      void server.close().then(() => process.exit(0));
    });
  say(`ready at ${url}, talking to ${config.baseUrl}; every client sends its own API key`);
}

try {
  const mode = parseMode(process.argv.slice(2));
  if (mode.kind === "help") process.stdout.write(USAGE);
  else await (mode.kind === "http" ? overHttp(mode) : overStdio());
} catch (error) {
  say(error instanceof ConfigError ? error.message : String(error));
  process.exit(1);
}
