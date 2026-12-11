import { resolve } from "node:path";
import { z } from "zod";
import { ChainKey } from "@diversify/shared";

const bool = z
  .enum(["true", "false", "1", "0", "yes", "no"])
  .transform((v) => v === "true" || v === "1" || v === "yes");
const list = z.string().transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));

/** Public endpoints are fine for monitoring and testing; use your own RPC for production volume. */
const DEFAULT_RPC: Record<ChainKey, string[]> = {
  ethereum: ["https://ethereum-rpc.publicnode.com"],
  bsc: ["https://bsc-rpc.publicnode.com", "https://bsc-dataseed.bnbchain.org"],
  solana: ["https://solana.publicnode.com", "https://api.mainnet-beta.solana.com"],
  sepolia: ["https://ethereum-sepolia-rpc.publicnode.com"],
  "bsc-testnet": ["https://bsc-testnet-rpc.publicnode.com"],
  "solana-devnet": ["https://api.devnet.solana.com"],
  mock: [],
};

const Env = z.object({
  ACCRUE_HOST: z.string().default("127.0.0.1"),
  /** Extra host names the panel answers to (comma-separated), e.g. a Tailscale name or a LAN hostname. */
  ACCRUE_ALLOWED_HOSTS: z.string().optional(),
  ACCRUE_PORT: z.coerce.number().int().default(8787),
  ACCRUE_DATA_DIR: z.string().default("./data"),
  ACCRUE_WEB_DIR: z.string().optional(),
  ACCRUE_ALLOW_LIVE: bool.default(false),
  ACCRUE_AUTH: z.enum(["wallet", "none"]).default("wallet"),
  ACCRUE_ADMIN_ADDRESSES: list.default([]),
  ACCRUE_MASTER_PASSWORD_FILE: z.string().optional(),
  // Production default: the three mainnets. Add "mock" (simulator) or testnets for development only.
  ACCRUE_CHAINS: list.pipe(z.array(ChainKey)).default(["ethereum", "bsc", "solana"]),
  ACCRUE_POLL_MS: z.coerce.number().int().min(500).default(4000),
  // Polling slows to this when no deposit or open execution was seen for a while; it speeds back up on activity.
  ACCRUE_POLL_IDLE_MS: z.coerce.number().int().min(500).default(20_000),
  // always: a long-running service. on_demand: started when needed (laptop), catches up first, defers token-list sync.
  ACCRUE_MODE: z.enum(["always", "on_demand"]).default("always"),
  // on_demand/headless runs: exit by itself after this many seconds with nothing left to do (0 = never).
  ACCRUE_EXIT_WHEN_IDLE_SEC: z.coerce.number().int().min(0).default(0),
  // How long a stop request waits for in-flight scans and trade steps before closing the database.
  ACCRUE_SHUTDOWN_GRACE_SEC: z.coerce.number().int().min(1).default(20),
  // Operational log (events table) retention; audit entries (*.audit) are only trimmed by the row cap.
  ACCRUE_EVENT_RETENTION_DAYS: z.coerce.number().min(0).default(30),
  ACCRUE_EVENT_MAX_ROWS: z.coerce.number().int().min(1000).default(50_000),
  ACCRUE_SESSION_HOURS: z.coerce.number().min(1).default(12),
  ACCRUE_COOKIE_SECURE: bool.default(false),
  ACCRUE_JUPITER_URL: z.string().url().optional(),
  ACCRUE_JUPITER_API_KEY: z.string().optional(),
  ACCRUE_COINGECKO_API_KEY: z.string().optional(),
  ACCRUE_LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  ACCRUE_RPC_ETHEREUM: list.optional(),
  ACCRUE_RPC_BSC: list.optional(),
  ACCRUE_RPC_SOLANA: list.optional(),
  ACCRUE_RPC_SEPOLIA: list.optional(),
  ACCRUE_RPC_BSC_TESTNET: list.optional(),
  ACCRUE_RPC_SOLANA_DEVNET: list.optional(),
  ACCRUE_VAULT_FACTORY_ETHEREUM: z.string().optional(),
  ACCRUE_VAULT_FACTORY_BSC: z.string().optional(),
  ACCRUE_VAULT_FACTORY_SEPOLIA: z.string().optional(),
  ACCRUE_VAULT_FACTORY_BSC_TESTNET: z.string().optional(),
});

export interface Config {
  host: string;
  allowedHosts: string[];
  port: number;
  dataDir: string;
  webDir: string | null;
  allowLive: boolean;
  authMode: "wallet" | "none";
  adminAddresses: string[];
  masterPasswordFile: string | null;
  chains: ChainKey[];
  pollMs: number;
  /** Polling interval while nothing is happening (>= pollMs). */
  pollIdleMs: number;
  mode: "always" | "on_demand";
  exitWhenIdleSec: number;
  shutdownGraceSec: number;
  eventRetentionDays: number;
  eventMaxRows: number;
  sessionHours: number;
  cookieSecure: boolean;
  jupiterUrl: string | undefined;
  jupiterApiKey: string | undefined;
  /** CoinGecko demo key for the market-cap ranking; optional (the keyless limits are enough for one daily sync). */
  coingeckoApiKey: string | undefined;
  logLevel: string;
  rpc: Record<ChainKey, string[]>;
  /** Deployed AccrueVaultFactory per EVM chain (non-custodial mode). Unset = mode unavailable there. */
  vaultFactory: Partial<Record<ChainKey, string>>;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = Env.parse(env);
  const isLoopback = ["127.0.0.1", "localhost", "::1"].includes(e.ACCRUE_HOST);
  if (e.ACCRUE_AUTH === "none" && !isLoopback) {
    throw new Error("ACCRUE_AUTH=none is only allowed when ACCRUE_HOST is a loopback address");
  }
  return {
    host: e.ACCRUE_HOST,
    allowedHosts: [
      ...(e.ACCRUE_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
      ...(["0.0.0.0", "::"].includes(e.ACCRUE_HOST) ? [] : [e.ACCRUE_HOST]),
    ],
    port: e.ACCRUE_PORT,
    dataDir: resolve(e.ACCRUE_DATA_DIR),
    webDir: e.ACCRUE_WEB_DIR ? resolve(e.ACCRUE_WEB_DIR) : null,
    allowLive: e.ACCRUE_ALLOW_LIVE,
    authMode: e.ACCRUE_AUTH,
    adminAddresses: e.ACCRUE_ADMIN_ADDRESSES,
    masterPasswordFile: e.ACCRUE_MASTER_PASSWORD_FILE ?? null,
    chains: e.ACCRUE_CHAINS,
    pollMs: e.ACCRUE_POLL_MS,
    pollIdleMs: Math.max(e.ACCRUE_POLL_IDLE_MS, e.ACCRUE_POLL_MS),
    mode: e.ACCRUE_MODE,
    exitWhenIdleSec: e.ACCRUE_EXIT_WHEN_IDLE_SEC,
    shutdownGraceSec: e.ACCRUE_SHUTDOWN_GRACE_SEC,
    eventRetentionDays: e.ACCRUE_EVENT_RETENTION_DAYS,
    eventMaxRows: e.ACCRUE_EVENT_MAX_ROWS,
    sessionHours: e.ACCRUE_SESSION_HOURS,
    cookieSecure: e.ACCRUE_COOKIE_SECURE,
    jupiterUrl: e.ACCRUE_JUPITER_URL,
    jupiterApiKey: e.ACCRUE_JUPITER_API_KEY,
    coingeckoApiKey: e.ACCRUE_COINGECKO_API_KEY,
    logLevel: e.ACCRUE_LOG_LEVEL,
    vaultFactory: {
      ethereum: e.ACCRUE_VAULT_FACTORY_ETHEREUM, bsc: e.ACCRUE_VAULT_FACTORY_BSC,
      sepolia: e.ACCRUE_VAULT_FACTORY_SEPOLIA, "bsc-testnet": e.ACCRUE_VAULT_FACTORY_BSC_TESTNET,
    },
    rpc: {
      ethereum: e.ACCRUE_RPC_ETHEREUM ?? DEFAULT_RPC.ethereum,
      bsc: e.ACCRUE_RPC_BSC ?? DEFAULT_RPC.bsc,
      solana: e.ACCRUE_RPC_SOLANA ?? DEFAULT_RPC.solana,
      sepolia: e.ACCRUE_RPC_SEPOLIA ?? DEFAULT_RPC.sepolia,
      "bsc-testnet": e.ACCRUE_RPC_BSC_TESTNET ?? DEFAULT_RPC["bsc-testnet"],
      "solana-devnet": e.ACCRUE_RPC_SOLANA_DEVNET ?? DEFAULT_RPC["solana-devnet"],
      mock: [],
    },
  };
}
