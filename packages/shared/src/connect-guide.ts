import type { ConnectInfo } from "./api.ts";
import { publicMcpUrl } from "./hosted-clients.ts";
import {
  forcedCommand,
  MCP_CLIENT_FILES,
  mcpClientEntry,
  overSsh,
  remoteLine,
  SSH_DESTINATION,
  sshWords,
  type McpClientId,
  type McpLaunch,
} from "./mcp-clients.ts";

/**
 * What the owner pastes to connect an AI client or a terminal, written out in full (ADR 0030). The engine mostly runs on a server and the
 * client somewhere else, so every line is made for the machine it is pasted on.
 */

/** How the client's machine reaches the engine. `here`: it is the same machine. */
export type ConnectRoute = { via: "here" } | { via: "ssh"; destination: string } | { via: "https"; url: string };

/** Something to paste: in a terminal, or into the client's settings file. */
export interface PasteLine {
  text: string;
  /** The file it goes into; null: a terminal. */
  file: string | null;
}

export interface ConnectLines {
  /** Puts the `diversify` command on the client's machine; null: nothing to install. */
  install: PasteLine | null;
  /** Asks the owner for a key by a code. */
  ask: PasteLine;
  /** Tells the client about diversify; null: `ask` did it, or printed what to paste. */
  add: PasteLine | null;
  /**
   * What stands before the computer's public key in the server's authorized_keys to hold that key to this one connection; null: no SSH. Without it
   * whoever can use the SSH key can run anything on the server, whatever access the AI was given.
   */
  restrict: PasteLine | null;
}

/** The code is good for this long; without a terminal of its own the command would give up after 50 seconds. */
const PATIENCE = ["--timeout", "10m"];

const terminal = (text: string): PasteLine => ({ text, file: null });
const more = (launch: McpLaunch, ...args: string[]): McpLaunch => ({ ...launch, args: [...launch.args, ...args] });

/** An address as the browser names it: https, no path. Anything else would send the key, or fetch the program, where others can reach in. */
const HTTPS_ORIGIN = /^https:\/\/(\[[\da-f:.]+\]|[a-z\d.-]+)(:\d{1,5})?$/i;
function assertRoute(route: ConnectRoute): void {
  if (route.via === "ssh" && !validDestination(route.destination)) throw new Error("Not an SSH destination.");
  if (route.via === "https" && !HTTPS_ORIGIN.test(route.url)) throw new Error("Not an https address.");
}

export const validDestination = (value: string): boolean => SSH_DESTINATION.test(value) && !/[@:]$/.test(value);

/** What the key is saved under: the client and a word for the machine, so two laptops get a key each. */
export function profileFor(client: McpClientId, machine: string): string {
  const word = machine
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-$/, "");
  return word ? `${client}-${word}` : client;
}

/** Runs the `diversify` command where the engine is. `docker exec` gets a terminal only for a person's session: it would garble the protocol. */
const onServer = (route: Exclude<ConnectRoute, { via: "https" }>, launch: McpLaunch): PasteLine =>
  terminal(route.via === "here" ? remoteLine(launch) : ["ssh", route.destination, ...sshWords(launch)].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" "));

/** The address of the client's package. Only over https: what comes this way runs on the owner's computer. */
export const packageUrl = (url: string, info: ConnectInfo): string | null => (info.clientPackage === null ? null : `${url}${info.clientPackage}`);

const installLine = (url: string, info: ConnectInfo): PasteLine | null => {
  const from = packageUrl(url, info);
  return from === null ? null : terminal(`npm install -g ${from}`);
};

export function connectLines(client: McpClientId, route: ConnectRoute, profile: string, info: ConnectInfo): ConnectLines {
  assertRoute(route);
  if (route.via === "https")
    return {
      install: installLine(route.url, info),
      ask: terminal(`diversify agent setup ${client} --url ${route.url} --profile ${profile}`),
      add: null,
      restrict: null,
    };
  const serve = more(info.launch, "mcp", "serve", "--profile", profile);
  const launch = route.via === "ssh" ? overSsh(route.destination, serve) : serve;
  return {
    install: null,
    ask: onServer(route, more(info.launch, "connect", "--profile", profile, ...PATIENCE)),
    add: { text: mcpClientEntry(client, launch, "diversify", client === "claude-code" ? "user" : undefined), file: MCP_CLIENT_FILES[client] },
    restrict: route.via === "ssh" ? { text: forcedCommand(serve), file: "~/.ssh/authorized_keys" } : null,
  };
}

/** Signing a person's own terminal in as the owner. */
export function terminalLines(route: ConnectRoute, info: ConnectInfo): { install: PasteLine | null; login: PasteLine } {
  assertRoute(route);
  if (route.via === "https") return { install: installLine(route.url, info), login: terminal(`diversify login --url ${route.url}`) };
  const [first, ...rest] = info.launch.args;
  const launch = info.launch.command === "docker" && first === "exec" ? { ...info.launch, args: [first, "-t", ...rest] } : info.launch;
  const line = onServer(route, more(launch, "login"));
  return { install: null, login: route.via === "ssh" ? terminal(line.text.replace(/^ssh /, "ssh -t ")) : line };
}

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d+){3}|\[?::1\]?)$/i;
/** A name with a dot that is no address: `diversify`, the engine's name for its own containers, is none that another computer finds. */
const NAME = /^(?=.*[a-z])[a-z\d-]+(\.[a-z\d-]+)+$/i;

/**
 * The https address another computer can use, or null. First the one the panel is open at: it has just worked. A panel opened on loopback (at
 * the server, or through a tunnel) knows only the names the owner allowed. `origin` as the browser gives it: no path. Plain http is never offered: it would show the key to the network.
 */
export function httpsAddress(origin: string, info: ConnectInfo): string | null {
  const [, scheme, host = ""] = /^(https?):\/\/(\[[^\]]*\]|[^:/]+)/.exec(origin) ?? [];
  if (scheme === "https" && !LOOPBACK.test(host)) return origin;
  const named = info.https ? info.hosts.map((h) => h.replace(/:\d+$/, "")).find((h) => NAME.test(h) && !LOOPBACK.test(h)) : undefined;
  return named === undefined ? null : `https://${named.toLowerCase()}`;
}

/** The ways to let ChatGPT and Claude in from the internet (ADR 0023, docs/HOSTED_APPS.md). */
export const DOOR_WAYS = ["funnel", "domain", "tunnel"] as const;
export type DoorWay = (typeof DOOR_WAYS)[number];
const DOOR_PROFILE: Record<DoorWay, string> = { funnel: "public-funnel", domain: "public-caddy", tunnel: "chatgpt-tunnel" };

/** The `.env` lines and the command that open the door. `host`: the public name; the tunnel has none. */
export function doorLines(way: DoorWay, host: string, info: ConnectInfo): { env: PasteLine; start: PasteLine; mcpUrl: string | null } {
  const hosts = [...new Set([...info.hosts.filter((h) => !LOOPBACK.test(h)), "diversify"])];
  const env = [`DIVERSIFY_ALLOWED_HOSTS=${hosts.join(",")}`];
  if (way !== "tunnel") env.push(`DIVERSIFY_PUBLIC_MCP_HOST=${host}`);
  return {
    env: { text: env.join("\n"), file: ".env" },
    start: terminal(`docker compose --profile ${DOOR_PROFILE[way]} up -d --build`),
    mcpUrl: way === "tunnel" ? null : publicMcpUrl(host),
  };
}
