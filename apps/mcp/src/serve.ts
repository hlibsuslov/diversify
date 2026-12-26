import { publicMcpUrl } from "@diversify/shared";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { mcpKey, type ConfigFiles } from "./cli/credentials.ts";
import { ConfigError, createClient, isInsecureRemote, loadUrl, mcpUserAgent } from "./client.ts";
import { McpHttpServer } from "./http.ts";
import type { HttpOptions, Mode } from "./options.ts";
import { readScope } from "./scope.ts";
import { createMcpServer, logLine } from "./server.ts";
import { DrainingStdioTransport } from "./transport.ts";

type Env = Record<string, string | undefined>;

// stdout carries the MCP protocol: all diagnostics go to stderr.
export const say = (message: string) => process.stderr.write(`diversify-mcp: ${message}\n`);

function warnAbout({ baseUrl, deprecatedEnv }: { baseUrl: string; deprecatedEnv: string[] }): void {
  for (const line of deprecatedEnv) say(`warning: ${line}`);
  if (isInsecureRemote(baseUrl)) say(`warning: ${baseUrl} is plain http on a non-local host, so the API key travels unencrypted. Use https.`);
}

async function overStdio(env: Env, files: ConfigFiles): Promise<void> {
  const config = mcpKey(env, files);
  warnAbout(config);
  const api = createClient({ ...config, userAgent: mcpUserAgent() });
  // Read tools only until the key's scope is known; get_permissions reads it again later if the server was not up yet.
  const scope = await readScope(api);
  if (scope === null) say("warning: could not read this key's scope yet; only read tools are listed until get_permissions succeeds.");
  // The client's first message picks the protocol: 2026-07-28, or 2025-11-25 and older (docs/design/mcp.md).
  serveStdio(() => createMcpServer(api, scope ?? "read").server, {
    transport: new DrainingStdioTransport(),
    onerror: (error) => process.stderr.write(logLine(error)),
  });
  say(`ready, talking to ${config.baseUrl}${scope ? ` with a ${scope} key` : ""}${config.profile === null ? "" : ` (profile ${config.profile})`}`);
}

async function overHttp(options: HttpOptions, env: Env): Promise<void> {
  const config = loadUrl(env);
  warnAbout(config);
  if (env.DIVERSIFY_API_KEY ?? env.ACCRUE_API_KEY)
    say("warning: the API key in the environment is not used over HTTP: every client sends its own. Take it out.");
  if (env.DIVERSIFY_PROFILE !== undefined) say("warning: the profile is not used over HTTP: every client sends its own API key.");
  if (options.door) say("this is the public door: it takes only keys made for the internet.");
  else if (options.remote)
    say(`WARNING: ${options.host} can be reached from other machines, and API keys travel unencrypted over plain http. Put TLS in front.`);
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
  say(
    `ready at ${url}, talking to ${config.baseUrl}; every client sends its own API key${options.door?.host ? `; ChatGPT and Claude connect at ${publicMcpUrl(options.door.host)}` : ""}`,
  );
}

/** Starts the MCP server and returns once it serves; the process then lives as long as its client, or until a signal. */
export const serveMcp = (mode: Exclude<Mode, { kind: "help" }>, env: Env, files: ConfigFiles): Promise<void> =>
  mode.kind === "http" ? overHttp(mode, env) : overStdio(env, files);
