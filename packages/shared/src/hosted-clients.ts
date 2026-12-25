import { z } from "zod";

/**
 * AI apps that run on their vendor's machines and call this engine over the internet (ADR 0023). Each is pinned: the address that names
 * it and the one page an answer may go back to. Nothing is fetched and nobody can register another one.
 */

export const HostedClientId = z.enum(["chatgpt", "claude"]);
export type HostedClientId = z.infer<typeof HostedClientId>;

export interface HostedClient {
  id: HostedClientId;
  name: string;
  /** OAuth's `client_id`: the address of the document the vendor describes the app in. */
  clientId: string;
  redirectUri: string;
}

/**
 * ChatGPT (developers.openai.com/plugins/build/auth, read 2026-12-24): this pair is what it uses with a server that names itself in every
 * answer (`iss`, RFC 9207), as ours does. Claude: claude.ai/oauth/mcp-oauth-client-metadata, fetched 2026-12-24.
 */
export const HOSTED_CLIENTS: readonly HostedClient[] = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    clientId: "https://chatgpt.com/oauth/client.json",
    redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
  },
  {
    id: "claude",
    name: "Claude",
    clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    redirectUri: "https://claude.ai/api/mcp/auth_callback",
  },
];

export const hostedClient = (id: HostedClientId): HostedClient => HOSTED_CLIENTS.find((c) => c.id === id)!;

/** What the door names itself to the engine with: such a request may only use a key made for the internet. */
export const DOOR_HEADER = "x-diversify-door";

/** A name on the internet as DNS has it: at least two labels, no port, no address. */
const PUBLIC_HOST = /^(?=.{4,253}$)(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z][a-z\d-]{0,61}[a-z\d]$/;

/** The host name in the form it is compared in, or null when it can't be one that others reach. */
export function publicHost(raw: string): string | null {
  const host = raw.trim().toLowerCase();
  return PUBLIC_HOST.test(host) && !/\.(localhost|local|internal|lan)$/.test(host) ? host : null;
}

/** The address an app is given, exactly: OAuth compares it letter by letter. */
export const publicMcpUrl = (host: string): string => `https://${host}/mcp`;
