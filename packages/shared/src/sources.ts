import { z } from "zod";
import { CHAINS, ChainKey, getExplorerOverrides, type ExplorerTemplates } from "./chains.ts";

/** This package compiles against ES only; `URL` exists at runtime in Node and in browsers. */
declare class URL {
  constructor(input: string);
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly host: string;
  readonly hostname: string;
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
}

/**
 * Data sources the owner can swap for their own: block explorers, contract checkers, the AI assistant
 * the "Ask AI" link opens, and RPC nodes. Everything here is plain URLs; nothing is fetched by the
 * browser except through the links the owner clicks.
 */

// ---------- URL rules ----------

const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".internal", ".home.arpa", ".onion", ".i2p"];

/** Hosts where plain http is acceptable: this machine, the LAN, a compose service name, Tor and I2P. */
function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  if (LOCAL_SUFFIXES.some((s) => h.endsWith(s))) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  if (h.includes(":")) return /^(fc|fd|fe80)/.test(h);
  return !h.includes("."); // single-label name: a docker/compose service or a LAN machine
}

const PLACEHOLDER = /\{([A-Za-z]*)\}/g;

/** The URL when it is https, or http to a local host, without embedded credentials. Otherwise null. */
function webUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && isLocalHost(url.hostname) ? url : null;
}

/** A URL template with exactly the allowed `{name}` placeholders, all of `required` present, valid once filled in. */
function validTemplate(tpl: string, allowed: readonly string[], required: string): boolean {
  const names = [...tpl.matchAll(PLACEHOLDER)].map((m) => m[1]!);
  if (!names.includes(required) || names.some((n) => !allowed.includes(n))) return false;
  const x = tpl.replace(PLACEHOLDER, "x");
  if (/[{}]/.test(x)) return false;
  // A placeholder belongs in the path or query: the host must not depend on it.
  const a = webUrl(x);
  const b = webUrl(tpl.replace(PLACEHOLDER, "y"));
  return a !== null && b !== null && a.host === b.host;
}

/** An explorer template: one of `{}` stands for the transaction hash, address or token. */
export const isExplorerTemplate = (tpl: string): boolean => validTemplate(tpl, [""], "");
export const isCheckerTemplate = (tpl: string): boolean => validTemplate(tpl, ["address", "chain", "chainId"], "address");
export const isAiTemplate = (tpl: string): boolean => validTemplate(tpl, ["prompt"], "prompt");
export const isRpcUrl = (url: string): boolean => !/[{}]/.test(url) && webUrl(url) !== null;

/** RPC URLs often carry an API key in the path or query: show only where it points. */
export function redactRpcUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" && !u.search && !u.username ? `${u.origin}` : `${u.origin}/***`;
  } catch {
    return "***";
  }
}

// ---------- Explorer presets ----------

const DEFAULT_EXPLORER_NAME: Record<ChainKey, string> = {
  ethereum: "Etherscan",
  bsc: "BscScan",
  solana: "Solscan",
  sepolia: "Etherscan Sepolia",
  "bsc-testnet": "BscScan Testnet",
  "solana-devnet": "Solscan Devnet",
  mock: "Explorer",
};

export interface ExplorerPreset {
  id: string;
  /** Brand name of the explorer; not translated. */
  name: string;
  templates: ExplorerTemplates;
}

const same = (a: ExplorerTemplates, b: ExplorerTemplates) => a.tx === b.tx && a.address === b.address && a.token === b.token;
const builtinTemplates = (chain: ChainKey): ExplorerTemplates => ({
  tx: CHAINS[chain].explorerTx,
  address: CHAINS[chain].explorerAddress,
  token: CHAINS[chain].explorerToken,
});

const BLOCKSCOUT_PUBLIC: Partial<Record<ChainKey, string>> = { ethereum: "https://eth.blockscout.com", sepolia: "https://eth-sepolia.blockscout.com" };

/** Blockscout style: /tx, /address and /token pages. Otterscan has no token page; the address page shows it. */
const blockscout = (base: string): ExplorerTemplates => ({ tx: `${base}/tx/{}`, address: `${base}/address/{}`, token: `${base}/token/{}` });
const otterscan = (base: string): ExplorerTemplates => ({ tx: `${base}/tx/{}`, address: `${base}/address/{}`, token: `${base}/address/{}` });

/** Explorers the owner can pick from for one chain. The first entry is always the built-in one. */
export function explorerPresets(chain: ChainKey): ExplorerPreset[] {
  const meta = CHAINS[chain];
  if (meta.kind === "mock") return [];
  const presets: ExplorerPreset[] = [{ id: "default", name: DEFAULT_EXPLORER_NAME[chain], templates: builtinTemplates(chain) }];
  if (meta.kind === "evm") {
    const pub = BLOCKSCOUT_PUBLIC[chain];
    if (pub) presets.push({ id: "blockscout", name: "Blockscout", templates: blockscout(pub) });
    presets.push(
      { id: "blockscout-local", name: "Blockscout (local)", templates: blockscout("http://localhost:4000") },
      { id: "otterscan-local", name: "Otterscan (local)", templates: otterscan("http://localhost:5100") },
    );
    return presets;
  }
  const cluster = meta.testnet ? "?cluster=devnet" : "";
  presets.push(
    {
      id: "solanafm",
      name: "SolanaFM",
      templates: {
        tx: `https://solana.fm/tx/{}${meta.testnet ? "?cluster=devnet-solana" : ""}`,
        address: `https://solana.fm/address/{}${meta.testnet ? "?cluster=devnet-solana" : ""}`,
        token: `https://solana.fm/address/{}${meta.testnet ? "?cluster=devnet-solana" : ""}`,
      },
    },
    {
      id: "solana-explorer",
      name: "Solana Explorer",
      templates: {
        tx: `https://explorer.solana.com/tx/{}${cluster}`,
        address: `https://explorer.solana.com/address/{}${cluster}`,
        token: `https://explorer.solana.com/address/{}${cluster}`,
      },
    },
  );
  return presets;
}

/** The preset these templates equal, or "custom". */
export function explorerPresetId(chain: ChainKey, templates: ExplorerTemplates): string {
  return explorerPresets(chain).find((p) => same(p.templates, templates))?.id ?? "custom";
}

/** Name of the explorer in use for a chain: the picked preset, the host of a custom one, or the built-in. */
export function explorerName(chain: ChainKey): string {
  const own = getExplorerOverrides()[chain];
  if (!own) return DEFAULT_EXPLORER_NAME[chain];
  const preset = explorerPresets(chain).find((p) => same(p.templates, own));
  if (preset) return preset.name;
  return webUrl(own.address.replace(PLACEHOLDER, "x"))?.host ?? DEFAULT_EXPLORER_NAME[chain];
}

// ---------- Contract checks ----------

/** Links a contract-check menu can show. `ai` is the "Ask AI" link. */
export const BUILTIN_CHECKS = ["explorer", "code", "goplus", "tokensniffer", "rugcheck", "ai"] as const;
export type BuiltinCheck = (typeof BUILTIN_CHECKS)[number];

export const AI_TARGETS = ["chatgpt", "claude", "perplexity", "custom"] as const;
export type AiTarget = (typeof AI_TARGETS)[number];

/** Where each ready-made assistant takes a prompt; `{prompt}` is URL-encoded when the link is built. */
export const AI_TEMPLATES: Record<Exclude<AiTarget, "custom">, string> = {
  chatgpt: "https://chatgpt.com/?q={prompt}",
  claude: "https://claude.ai/new?q={prompt}",
  perplexity: "https://www.perplexity.ai/search?q={prompt}",
};

// ---------- Settings schema ----------

const explorerTemplate = z
  .string()
  .trim()
  .max(300)
  .refine(isExplorerTemplate, "Use https:// (http:// only for local hosts) and include {} where the value goes");
const checkerTemplate = z
  .string()
  .trim()
  .max(500)
  .refine(isCheckerTemplate, "Use https:// (http:// only for local hosts) and include {address}; {chain} and {chainId} are optional");
const aiTemplate = z.string().trim().max(500).refine(isAiTemplate, "Use https:// (http:// only for local hosts) and include {prompt}");
export const RpcUrl = z.string().trim().max(500).refine(isRpcUrl, "Use an https:// URL (http:// only for local hosts)");

export const ExplorerTemplatesSchema = z.object({ tx: explorerTemplate, address: explorerTemplate, token: explorerTemplate });

const notMock = (m: Partial<Record<ChainKey, unknown>>) => !("mock" in m);

export const CustomChecker = z.object({
  id: z.string().min(1).max(40),
  /** Shown on the link; not translated. */
  name: z.string().trim().min(1).max(40),
  urlTemplate: checkerTemplate,
});
export type CustomChecker = z.infer<typeof CustomChecker>;

export const Sources = z.object({
  /** Per chain, URL templates that replace the built-in explorer. Missing chain = built-in. */
  explorers: z.partialRecord(ChainKey, ExplorerTemplatesSchema).refine(notMock, "The simulator has no explorer"),
  checkers: z.object({
    /** Built-in links the owner switched off. */
    disabled: z.array(z.enum(BUILTIN_CHECKS)).max(BUILTIN_CHECKS.length),
    custom: z.array(CustomChecker).max(10),
  }),
  aiAssistant: z
    .object({ target: z.enum(AI_TARGETS), customTemplate: aiTemplate.nullable() })
    .refine((a) => a.target !== "custom" || a.customTemplate !== null, "A custom assistant needs a template with {prompt}"),
  /** Per chain, RPC URLs tried in order. They win over DIVERSIFY_RPC_* and the built-in defaults. Missing chain = environment/defaults. */
  rpc: z.partialRecord(ChainKey, z.array(RpcUrl).max(5)).refine(notMock, "The simulator has no RPC"),
});
export type Sources = z.infer<typeof Sources>;
export const SourcesPatch = Sources.partial();
export type SourcesPatch = z.infer<typeof SourcesPatch>;

export function defaultSources(): Sources {
  return { explorers: {}, checkers: { disabled: [], custom: [] }, aiAssistant: { target: "chatgpt", customTemplate: null }, rpc: {} };
}

/** Stored sources may predate a field: fill what is missing from the defaults. */
export function mergeSources(stored: Partial<Sources> | undefined): Sources {
  const d = defaultSources();
  return {
    explorers: stored?.explorers ?? d.explorers,
    checkers: { ...d.checkers, ...stored?.checkers },
    aiAssistant: { ...d.aiAssistant, ...stored?.aiAssistant },
    rpc: stored?.rpc ?? d.rpc,
  };
}

/** Drops what changes nothing (built-in explorers, empty or repeated RPC lists) so "unset" has one stored form. */
export function cleanSources<T extends SourcesPatch>(s: T): T {
  const out: SourcesPatch = { ...s };
  if (s.explorers) {
    out.explorers = Object.fromEntries(Object.entries(s.explorers).filter(([chain, t]) => !same(t, builtinTemplates(chain as ChainKey))));
  }
  if (s.rpc) {
    out.rpc = Object.fromEntries(
      Object.entries(s.rpc)
        .map(([chain, urls]) => [chain, [...new Set(urls)]] as const)
        .filter(([, urls]) => urls.length > 0),
    );
  }
  return out as T;
}

// ---------- RPC test ----------

export const RpcTestRequest = z.object({
  chain: ChainKey.exclude(["mock"]),
  url: RpcUrl,
});
export type RpcTestRequest = z.infer<typeof RpcTestRequest>;

export const RpcTestResult = z.object({
  ok: z.boolean(),
  /** Latest block (EVM) or block height (Solana), as a decimal string. */
  blockHeight: z.string().nullable(),
  latencyMs: z.number().nullable(),
  error: z.string().nullable(),
});
export type RpcTestResult = z.infer<typeof RpcTestResult>;
