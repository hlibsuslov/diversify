import { parseArgs } from "node:util";
import { ConfigError } from "./client.ts";

export const DEFAULT_HTTP_PORT = 8788;
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

export const USAGE = `diversify-mcp: the diversify MCP server.

  diversify-mcp                       over stdio, with the API key in DIVERSIFY_API_KEY or saved under DIVERSIFY_PROFILE
  diversify-mcp --http [host:port]    over Streamable HTTP at http://127.0.0.1:${DEFAULT_HTTP_PORT}/mcp; every client sends its own API key

  --allow-remote       with --http: listen on an address other machines can reach
  --allow-host <name>  with --http: another host name clients use for this server (may be repeated)

DIVERSIFY_URL is the engine's address (http://127.0.0.1:8787).
`;

export interface HttpOptions {
  /** As it is bound and as a URL writes it: an IPv6 address in brackets. */
  host: string;
  port: number;
  /** The names a request's Host and Origin may have, without ports. */
  hostnames: string[];
  remote: boolean;
}

export type Mode = { kind: "stdio" } | { kind: "help" } | ({ kind: "http" } & HttpOptions);

/** Reads "", "9000", "host", "host:9000" or "[::1]:9000". */
function parseAddress(raw: string): { host: string; port: number } {
  const wrong = () => new ConfigError(`--http takes host:port, for example 127.0.0.1:${DEFAULT_HTTP_PORT}, not "${raw}".`);
  if (raw === "") return { host: "127.0.0.1", port: DEFAULT_HTTP_PORT };
  const m = /^(\d+)$|^(\[[\da-f:.]+\]|[\w.-]+)(?::(\d+))?$/i.exec(raw);
  if (!m) throw wrong();
  const port = m[1] ?? m[3];
  if (port !== undefined && Number(port) > 65_535) throw wrong();
  return { host: (m[2] ?? "127.0.0.1").toLowerCase(), port: port === undefined ? DEFAULT_HTTP_PORT : Number(port) };
}

/** `--http` alone or with a value: parseArgs knows only options that always or never take one. */
function withValue(argv: string[]): string[] {
  return argv.flatMap((arg, i) => (arg === "--http" && (argv[i + 1] === undefined || argv[i + 1]!.startsWith("-")) ? ["--http="] : [arg]));
}

/** What the command line asks for. HTTP only when it says so, and beyond this machine only when it says that too. `help`: where to read on. */
export function parseMode(argv: string[], help = "diversify-mcp --help"): Mode {
  let values: { http?: string; "allow-remote"?: boolean; "allow-host"?: string[]; help?: boolean };
  try {
    ({ values } = parseArgs({
      args: withValue(argv),
      options: {
        http: { type: "string" },
        "allow-remote": { type: "boolean" },
        "allow-host": { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    throw new ConfigError(`${error instanceof Error ? error.message : String(error)} (${help})`);
  }
  if (values.help) return { kind: "help" };
  if (values.http === undefined) {
    if (values["allow-remote"] || values["allow-host"]) throw new ConfigError("--allow-remote and --allow-host belong to --http.");
    return { kind: "stdio" };
  }
  const { host, port } = parseAddress(values.http);
  const remote = !LOOPBACK.includes(host);
  if (remote && !values["allow-remote"])
    throw new ConfigError(
      `${host} can be reached from other machines, and API keys travel unencrypted over plain http. Listen on 127.0.0.1, or add --allow-remote if you mean it (a container's own network, or TLS in front).`,
    );
  // "0.0.0.0" and "[::]" are every address of this machine, and nobody's name for it.
  const own = host === "0.0.0.0" || host === "[::]" ? [] : [host];
  return { kind: "http", host, port, remote, hostnames: [...new Set([...LOOPBACK, ...own, ...(values["allow-host"] ?? []).map((h) => h.toLowerCase())])] };
}
