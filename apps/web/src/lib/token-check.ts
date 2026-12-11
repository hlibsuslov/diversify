import { AI_TEMPLATES, CHAINS, explorerName, explorerUrl, type BuiltinCheck, type ChainKey, type Sources, type Token } from "@diversify/shared";

/** Below this much DEX liquidity a normal buy can move the price noticeably. A warning, never a block. */
export const THIN_LIQUIDITY_USD = 10_000;

export function isThinLiquidity(token: Pick<Token, "market">): boolean {
  const liquidity = token.market?.liquidityUsd;
  return liquidity !== null && liquidity !== undefined && liquidity < THIN_LIQUIDITY_USD;
}

/** What the contract-check links need to know about a token. */
export type CheckableToken = Pick<Token, "chain" | "address" | "symbol" | "name">;

export interface ContractLink {
  /** A built-in check id ("explorer", "code", "goplus", ...) or "custom:<id>". */
  id: string;
  /** Brand name of the site; not translated. */
  name: string;
  url: string;
}

/** The simulator has no contract to inspect. */
export const isCheckable = (chain: ChainKey) => CHAINS[chain].kind !== "mock";

/** Mainnets only: the third-party checkers do not index test networks. */
const hasCheckers = (chain: ChainKey) => !CHAINS[chain].testnet;

const encode = (value: string) => encodeURIComponent(value);

/** Fills a custom checker's template; null when it needs a chain id this chain does not have (Solana). */
function fillChecker(template: string, { chain, address }: Pick<CheckableToken, "chain" | "address">): string | null {
  const chainId = CHAINS[chain].evmChainId;
  if (template.includes("{chainId}") && chainId === undefined) return null;
  return template.replace(/\{(address|chain|chainId)\}/g, (_, name: string) =>
    encode(name === "address" ? address : name === "chain" ? chain : String(chainId)),
  );
}

/**
 * Where the owner can inspect a token contract themselves. The simulator has nothing to inspect, so it
 * gets no links. EVM: explorer page, its code tab, GoPlus and TokenSniffer. Solana: Solscan and RugCheck.
 * Settings › Data sources can switch built-ins off, swap the explorer and add checkers of the owner's own.
 */
export function contractLinks({ chain, address }: Pick<CheckableToken, "chain" | "address">, sources: Sources["checkers"]): ContractLink[] {
  const meta = CHAINS[chain];
  if (meta.kind === "mock") return [];
  const off = new Set<string>(sources.disabled);
  const links: ContractLink[] = [];
  const add = (id: BuiltinCheck, name: string, url: string) => void (off.has(id) || links.push({ id, name, url }));
  add("explorer", explorerName(chain), explorerUrl(chain, "token", address));
  if (meta.kind === "evm") add("code", explorerName(chain), `${explorerUrl(chain, "address", address)}#code`);
  if (hasCheckers(chain)) {
    if (meta.kind === "solana") {
      add("rugcheck", "RugCheck", `https://rugcheck.xyz/tokens/${address}`);
    } else if (meta.evmChainId !== undefined) {
      add("goplus", "GoPlus", `https://gopluslabs.io/token-security/${meta.evmChainId}/${address}`);
      add("tokensniffer", "TokenSniffer", `https://tokensniffer.com/token/${meta.evmChainId}/${address}`);
    }
  }
  for (const c of sources.custom) {
    const url = fillChecker(c.urlTemplate, { chain, address });
    if (url) links.push({ id: `custom:${c.id}`, name: c.name, url });
  }
  return links;
}

/** Token names and symbols are written by whoever deployed the token: flatten and cap them before they enter a prompt. */
function untrusted(value: string, max: number): string {
  return value
    .replace(/[\s\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, max);
}

const REVIEW_POINTS: Record<"evm" | "solana", string> = {
  evm: "owner/admin privileges (owner(), roles, who holds them), mint, blacklist or whitelist, pause and trading-restriction functions",
  solana:
    "mint authority and freeze authority (are they renounced?), and any Token-2022 extensions: permanent delegate, transfer hook, transfer fee, default-frozen accounts",
};

/** The review prompt: English, under ~1500 characters. */
export function contractReviewPrompt(token: CheckableToken): string {
  const meta = CHAINS[token.chain];
  const kind = meta.kind === "solana" ? "solana" : "evm";
  // The built-in public explorer, even when the owner uses their own: the assistant cannot open a local one, and a private hostname should not leave the machine.
  const explorer = meta.explorerToken.replace("{}", () => token.address);
  return [
    "Review this token's contract and tell me, in plain language, what I should know before buying it.",
    "",
    `Chain: ${meta.name}`,
    `Token: "${untrusted(token.name, 60)}" (symbol "${untrusted(token.symbol, 20)}")`,
    `Contract address: ${token.address}`,
    `Explorer: ${explorer}`,
    "",
    "Please check:",
    `1. Privileges: ${REVIEW_POINTS[kind]}.`,
    kind === "evm"
      ? "2. Whether it is an upgradeable proxy, and who can upgrade it."
      : "2. Whether anyone can still change the mint's authorities or the token's metadata.",
    "3. Buy/sell taxes, trading limits, and any sign that selling can be blocked (honeypot).",
    "4. Liquidity (size, who holds the LP, whether it is locked) and how concentrated the top holders are.",
    "5. Who issues it. If it is a tokenized stock or other real-world asset (for example xStocks or Ondo), name the issuer, what backs it, and what the issuer can do to my balance.",
    "",
    "Use only what you can verify from the explorer and public sources, say what you could not verify, and end with a short list of red flags and a plain verdict.",
  ].join("\n");
}

/** The address an assistant opens at for this token, with the review prompt filled in; null when the owner switched the link off. */
export function aiReviewUrl(token: CheckableToken, { checkers, aiAssistant }: Pick<Sources, "checkers" | "aiAssistant">): string | null {
  if (checkers.disabled.includes("ai")) return null;
  const template = aiAssistant.target === "custom" ? aiAssistant.customTemplate : AI_TEMPLATES[aiAssistant.target];
  return template ? template.replace(/\{prompt\}/g, () => encode(contractReviewPrompt(token))) : null;
}

/**
 * Icons of the sites the check links lead to, saved once under public/services so the app never asks a
 * third party for them. Keys are a site's name in lower case, letters only.
 */
const SERVICE_ICONS: Record<string, string> = {
  chatgpt: "chatgpt",
  claude: "claude",
  perplexity: "perplexity",
  etherscan: "etherscan",
  bscscan: "bscscan",
  solscan: "solscan",
  solanafm: "solanafm",
  solanaexplorer: "solana-explorer",
  blockscout: "blockscout",
  goplus: "goplus",
  tokensniffer: "tokensniffer",
  rugcheck: "rugcheck",
  dexscreener: "dexscreener",
};

/** The saved icon for a site by its name ("Etherscan Sepolia" still gets Etherscan's), or null: callers then show a generic one. */
export function serviceIconSrc(name: string): string | null {
  const plain = name.toLowerCase().replace(/[^a-z]/g, "");
  const key = Object.keys(SERVICE_ICONS)
    .filter((k) => plain.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? `/services/${SERVICE_ICONS[key]}.png` : null;
}

const AI_NAMES = { chatgpt: "ChatGPT", claude: "Claude", perplexity: "Perplexity" } as const;

/** Name on the "Ask …" link: the assistant's brand, or the host of a custom one. */
export function aiAssistantName({ target, customTemplate }: Sources["aiAssistant"]): string {
  if (target !== "custom") return AI_NAMES[target];
  try {
    return new URL((customTemplate ?? "").replace(/\{prompt\}/g, "x")).host || "AI";
  } catch {
    return "AI";
  }
}
