import { resolve } from "node:path";
import { z } from "zod";
import { ChainKey, CHAINS, envSuffix, MAINNET_CHAINS, publicHost, readEnv } from "@diversify/shared";
import { KEY_PROVIDERS, type KeyField } from "./engine/key-providers.ts";
import { PUBLIC_SOLANA_RPC } from "./lib/public-rpc.ts";

const bool = z.enum(["true", "false", "1", "0", "yes", "no"]).transform((v) => v === "true" || v === "1" || v === "yes");
const list = z.string().transform((v) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

/** Public endpoints are fine for monitoring and testing; use your own RPC for production volume. */
const DEFAULT_RPC: Record<ChainKey, string[]> = {
  ethereum: ["https://ethereum-rpc.publicnode.com"],
  bsc: ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org"],
  solana: PUBLIC_SOLANA_RPC.mainnet,
  sepolia: ["https://ethereum-sepolia-rpc.publicnode.com"],
  "bsc-testnet": ["https://bsc-testnet-rpc.publicnode.com"],
  "solana-devnet": PUBLIC_SOLANA_RPC.devnet,
  mock: [],
};

/** One optional variable per service key, from the table of key providers (engine/key-providers.ts). */
type KeyEnvShape = { [K in (typeof KEY_PROVIDERS)[number] as K["env"]]: z.ZodOptional<z.ZodString> };
const keyEnv = Object.fromEntries(KEY_PROVIDERS.map((k) => [k.env, z.string().optional()])) as KeyEnvShape;

/** One optional list of endpoints per chain that has nodes (the simulator has none), and one vault factory per EVM chain. */
type EnvSuffix<S extends string> = S extends `${infer A}-${infer B}` ? `${Uppercase<A>}_${EnvSuffix<B>}` : Uppercase<S>;
type RpcVar = `DIVERSIFY_RPC_${EnvSuffix<Exclude<ChainKey, "mock">>}`;
type VaultFactoryVar = `DIVERSIFY_VAULT_FACTORY_${EnvSuffix<"ethereum" | "bsc" | "sepolia" | "bsc-testnet">}`;
const RPC_CHAINS = ChainKey.options.filter((c) => CHAINS[c].kind !== "mock");
const VAULT_CHAINS = ChainKey.options.filter((c) => CHAINS[c].kind === "evm");
const rpcVar = (chain: ChainKey) => `DIVERSIFY_RPC_${envSuffix(chain)}` as RpcVar;
const vaultFactoryVar = (chain: ChainKey) => `DIVERSIFY_VAULT_FACTORY_${envSuffix(chain)}` as VaultFactoryVar;
const rpcEnv = Object.fromEntries(RPC_CHAINS.map((c) => [rpcVar(c), list.optional()])) as Record<RpcVar, z.ZodOptional<typeof list>>;
const vaultFactoryEnv = Object.fromEntries(VAULT_CHAINS.map((c) => [vaultFactoryVar(c), z.string().optional()])) as Record<
  VaultFactoryVar,
  z.ZodOptional<z.ZodString>
>;

/** Vitest sets it in its workers. Only the defaults below look at it. */
const UNDER_TEST = process.env.VITEST === "true";

const Env = z.object({
  DIVERSIFY_HOST: z.string().default("127.0.0.1"),
  /** Extra host names the panel answers to (comma-separated), e.g. a Tailscale name or a LAN hostname. */
  DIVERSIFY_ALLOWED_HOSTS: z.string().optional(),
  DIVERSIFY_PORT: z.coerce.number().int().default(8787),
  /** The name on the internet of the MCP server's public door (ADR 0023), e.g. mcp.example.com. It opens nothing by itself. */
  DIVERSIFY_PUBLIC_MCP_HOST: z.string().optional(),
  DIVERSIFY_DATA_DIR: z.string().default("./data"),
  DIVERSIFY_WEB_DIR: z.string().optional(),
  // The name of the engine's container, as bin/diversify takes it: the setup guide writes `docker exec` with it (ADR 0030).
  DIVERSIFY_CONTAINER: z.string().optional(),
  DIVERSIFY_ALLOW_LIVE: bool.default(false),
  DIVERSIFY_AUTH: z.enum(["wallet", "none"]).default("wallet"),
  DIVERSIFY_ADMIN_ADDRESSES: list.default([]),
  DIVERSIFY_MASTER_PASSWORD_FILE: z.string().optional(),
  // Production default: the three mainnets. Add "mock" (simulator) or testnets for development only.
  DIVERSIFY_CHAINS: list.pipe(z.array(ChainKey)).default([...MAINNET_CHAINS]),
  DIVERSIFY_POLL_MS: z.coerce.number().int().min(500).default(4000),
  // Polling slows to this when no deposit or open execution was seen for a while; it speeds back up on activity.
  DIVERSIFY_POLL_IDLE_MS: z.coerce.number().int().min(500).default(20_000),
  // The simulator chain only: how long its transactions take to confirm (0 = at once), to watch a send or a buy as on a real chain.
  DIVERSIFY_SIMULATOR_CONFIRM_MS: z.coerce.number().int().min(0).max(60_000).default(0),
  // always: a long-running service. on_demand: started when needed (laptop), catches up first, defers token-list sync.
  DIVERSIFY_MODE: z.enum(["always", "on_demand"]).default("always"),
  // on_demand/headless runs: exit by itself after this many seconds with nothing left to do (0 = never).
  DIVERSIFY_EXIT_WHEN_IDLE_SEC: z.coerce.number().int().min(0).default(0),
  // How long a stop request waits for in-flight scans and trade steps before closing the database.
  DIVERSIFY_SHUTDOWN_GRACE_SEC: z.coerce.number().int().min(1).default(20),
  // Operational log (events table) retention; audit entries (*.audit) are only trimmed by the row cap.
  DIVERSIFY_EVENT_RETENTION_DAYS: z.coerce.number().min(0).default(30),
  DIVERSIFY_EVENT_MAX_ROWS: z.coerce.number().int().min(1000).default(50_000),
  DIVERSIFY_SESSION_HOURS: z.coerce.number().min(1).default(12),
  DIVERSIFY_COOKIE_SECURE: bool.default(false),
  // The owner says a tunnel (Cloudflare, Tailscale Funnel...) publishes this server. It starts nothing: it only refuses
  // settings that are unsafe behind one. Off until the owner approves docs/design/tunnels.md.
  DIVERSIFY_TUNNEL: bool.default(false),
  // Up to four token-paid buys of one Solana batch at a time (ADR 0015). Off until the owner turns it on; the tests run with it.
  DIVERSIFY_PARALLEL_LEGS: bool.default(UNDER_TEST),
  // Bought tokens of one Solana batch go on to the recipient several in a transaction (ADR 0015). Off and on like the one above.
  DIVERSIFY_SWEEP: bool.default(UNDER_TEST),
  DIVERSIFY_JUPITER_URL: z.string().url().optional(),
  ...keyEnv,
  DIVERSIFY_PYTH_URL: z.string().url().optional(),
  // What SEC EDGAR asks automated clients to name in the User-Agent (a company and an e-mail). Unset: EDGAR is never asked.
  DIVERSIFY_SEC_CONTACT: z.string().trim().max(100).optional(),
  DIVERSIFY_LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  ...rpcEnv,
  ...vaultFactoryEnv,
});

/** The service keys are the fields of KEY_PROVIDERS: each is the environment's value, or undefined (the panel's is merged in by applyProviderSettings). */
export interface Config extends Record<KeyField, string | undefined> {
  host: string;
  allowedHosts: string[];
  /** Where hosted AI apps reach the MCP server (ADR 0023); null: they do not. */
  publicMcpHost: string | null;
  port: number;
  dataDir: string;
  webDir: string | null;
  /** The engine's container; null: not named (ADR 0030). */
  container: string | null;
  allowLive: boolean;
  authMode: "wallet" | "none";
  adminAddresses: string[];
  masterPasswordFile: string | null;
  chains: ChainKey[];
  pollMs: number;
  /** Polling interval while nothing is happening (>= pollMs). */
  pollIdleMs: number;
  simulatorConfirmMs: number;
  mode: "always" | "on_demand";
  exitWhenIdleSec: number;
  shutdownGraceSec: number;
  eventRetentionDays: number;
  eventMaxRows: number;
  sessionHours: number;
  cookieSecure: boolean;
  /** A tunnel publishes this server (DIVERSIFY_TUNNEL); checked in loadConfig, opens nothing by itself. */
  tunnel: boolean;
  /** Buys of one Solana batch run in parallel (ADR 0015). */
  parallelLegs: boolean;
  /** Bought tokens of one Solana batch are forwarded several in a transaction (ADR 0015). */
  sweep: boolean;
  jupiterUrl: string | undefined;
  pythUrl: string | undefined;
  /** The contact sent to SEC EDGAR; undefined: companies' market caps are off. */
  secContact: string | undefined;
  logLevel: string;
  rpc: Record<ChainKey, string[]>;
  /** Which provider settings the environment set (they win over the ones entered in the panel). */
  fromEnv: { rpc: Partial<Record<ChainKey, boolean>> } & Record<KeyField, boolean>;
  /** Deployed DiversifyVaultFactory per EVM chain (non-custodial mode). Unset = mode unavailable there. */
  vaultFactory: Partial<Record<ChainKey, string>>;
}

const LOOPBACK = ["127.0.0.1", "localhost", "::1"];

/** Loopback in any spelling a Host header or the allowlist may use: any case, bracketed IPv6, with a port. */
function isLoopbackName(host: string): boolean {
  let name = host.trim().toLowerCase();
  if (name.startsWith("[")) name = name.slice(1, name.indexOf("]"));
  else if (name.split(":").length === 2) name = name.replace(/:\d*$/, "");
  return LOOPBACK.includes(name);
}

/** Every variable the server reads, taken from the schema. */
const ENV_NAMES = Env.keyof().options;

/** Wrong or without sign-in is refused at the start: the owner would otherwise look for the fault at the app that can't connect. */
function publicMcpHostOf(raw: string | undefined, auth: Config["authMode"]): string | null {
  if (!raw) return null;
  const host = publicHost(raw);
  if (!host) throw new Error("DIVERSIFY_PUBLIC_MCP_HOST takes a name on the internet alone, for example mcp.example.com: no https://, no port, no IP address");
  if (auth === "none") throw new Error("DIVERSIFY_PUBLIC_MCP_HOST needs DIVERSIFY_AUTH=wallet");
  return host;
}

/** Throws FormerEnvError when a variable is still set under the name it had up to 0.2.x. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(readEnv(ENV_NAMES, env));
  const keys = Object.fromEntries(KEY_PROVIDERS.map((k) => [k.field, e[k.env]])) as Record<KeyField, string | undefined>;
  const keysFromEnv = Object.fromEntries(KEY_PROVIDERS.map((k) => [k.field, e[k.env] !== undefined])) as Record<KeyField, boolean>;
  const isLoopback = LOOPBACK.includes(e.DIVERSIFY_HOST);
  if (e.DIVERSIFY_AUTH === "none" && !isLoopback) {
    throw new Error("DIVERSIFY_AUTH=none is only allowed when DIVERSIFY_HOST is a loopback address");
  }
  const publicMcpHost = publicMcpHostOf(e.DIVERSIFY_PUBLIC_MCP_HOST?.trim(), e.DIVERSIFY_AUTH);
  const extraHosts = (e.DIVERSIFY_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  if (e.DIVERSIFY_TUNNEL) {
    // A tunnel's connector reaches the server on loopback, so the loopback guard above does not protect it.
    const missing = [
      e.DIVERSIFY_AUTH !== "wallet" && "DIVERSIFY_AUTH=wallet",
      !e.DIVERSIFY_COOKIE_SECURE && "DIVERSIFY_COOKIE_SECURE=true",
      // The tunnel's public name is what sign-in messages and passkeys are bound to; a loopback name always passes the
      // Host check anyway (api/http.ts), so it does not count. The Host check does not tell tunnel traffic from local.
      !extraHosts.some((h) => !isLoopbackName(h)) && "the tunnel's host name in DIVERSIFY_ALLOWED_HOSTS",
    ].filter(Boolean);
    if (missing.length > 0) throw new Error(`DIVERSIFY_TUNNEL=true needs ${missing.join(", ")}`);
  }
  return {
    host: e.DIVERSIFY_HOST,
    allowedHosts: [...extraHosts, ...(["0.0.0.0", "::"].includes(e.DIVERSIFY_HOST) ? [] : [e.DIVERSIFY_HOST])],
    port: e.DIVERSIFY_PORT,
    publicMcpHost,
    dataDir: resolve(e.DIVERSIFY_DATA_DIR),
    webDir: e.DIVERSIFY_WEB_DIR ? resolve(e.DIVERSIFY_WEB_DIR) : null,
    container: e.DIVERSIFY_CONTAINER?.trim() || null,
    allowLive: e.DIVERSIFY_ALLOW_LIVE,
    authMode: e.DIVERSIFY_AUTH,
    adminAddresses: e.DIVERSIFY_ADMIN_ADDRESSES,
    masterPasswordFile: e.DIVERSIFY_MASTER_PASSWORD_FILE ?? null,
    chains: e.DIVERSIFY_CHAINS,
    pollMs: e.DIVERSIFY_POLL_MS,
    pollIdleMs: Math.max(e.DIVERSIFY_POLL_IDLE_MS, e.DIVERSIFY_POLL_MS),
    simulatorConfirmMs: e.DIVERSIFY_SIMULATOR_CONFIRM_MS,
    mode: e.DIVERSIFY_MODE,
    exitWhenIdleSec: e.DIVERSIFY_EXIT_WHEN_IDLE_SEC,
    shutdownGraceSec: e.DIVERSIFY_SHUTDOWN_GRACE_SEC,
    eventRetentionDays: e.DIVERSIFY_EVENT_RETENTION_DAYS,
    eventMaxRows: e.DIVERSIFY_EVENT_MAX_ROWS,
    sessionHours: e.DIVERSIFY_SESSION_HOURS,
    cookieSecure: e.DIVERSIFY_COOKIE_SECURE,
    tunnel: e.DIVERSIFY_TUNNEL,
    parallelLegs: e.DIVERSIFY_PARALLEL_LEGS,
    sweep: e.DIVERSIFY_SWEEP,
    jupiterUrl: e.DIVERSIFY_JUPITER_URL,
    ...keys,
    pythUrl: e.DIVERSIFY_PYTH_URL,
    secContact: e.DIVERSIFY_SEC_CONTACT || undefined,
    logLevel: e.DIVERSIFY_LOG_LEVEL,
    vaultFactory: Object.fromEntries(VAULT_CHAINS.map((c) => [c, e[vaultFactoryVar(c)]])),
    rpc: { ...(Object.fromEntries(RPC_CHAINS.map((c) => [c, e[rpcVar(c)] ?? DEFAULT_RPC[c]])) as Record<Exclude<ChainKey, "mock">, string[]>), mock: [] },
    fromEnv: {
      rpc: Object.fromEntries(RPC_CHAINS.map((c) => [c, e[rpcVar(c)] !== undefined])),
      ...keysFromEnv,
    },
  };
}
