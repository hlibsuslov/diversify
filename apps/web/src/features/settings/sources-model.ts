import { AI_TEMPLATES, CHAINS, isAiTemplate, isCheckerTemplate, isExplorerTemplate, type AiTarget, type ChainKey } from "@diversify/shared";

/**
 * Example values for link previews: public, nobody's (the burn address, the System Program, zero hashes), so a preview
 * never shows one of the owner's own addresses.
 */
const SAMPLE = {
  evm: { tx: `0x${"0".repeat(64)}`, address: "0x000000000000000000000000000000000000dEaD" },
  solana: { tx: "1".repeat(88), address: "11111111111111111111111111111111" },
} as const;

export type LinkKind = "tx" | "address" | "token";

function sampleFor(chain: ChainKey, kind: LinkKind): string {
  const family = CHAINS[chain].kind === "solana" ? SAMPLE.solana : SAMPLE.evm;
  return kind === "tx" ? family.tx : family.address;
}

/** The link an explorer template gives for an example value, the way explorerUrl() fills it; null when the template is not valid. */
export function explorerExample(template: string, chain: ChainKey, kind: LinkKind): string | null {
  const tpl = template.trim();
  if (!isExplorerTemplate(tpl)) return null;
  return tpl.replace("{}", () => sampleFor(chain, kind));
}

/** The link a custom checker gives for an example Ethereum token, encoded the way the contract-check menu does; null when not valid. */
export function checkerExample(template: string): string | null {
  const tpl = template.trim();
  if (!isCheckerTemplate(tpl)) return null;
  const values: Record<string, string> = { address: SAMPLE.evm.address, chain: "ethereum", chainId: String(CHAINS.ethereum.evmChainId) };
  return tpl.replace(/\{(address|chain|chainId)\}/g, (_, name: string) => encodeURIComponent(values[name] ?? ""));
}

/** Where "Ask AI" takes the owner: the host of the assistant's address; null for a custom one that is not valid yet. */
export function aiHost(target: AiTarget, customTemplate: string): string | null {
  const tpl = target === "custom" ? customTemplate.trim() : AI_TEMPLATES[target];
  if (!isAiTemplate(tpl)) return null;
  try {
    return new URL(tpl.replace(/\{prompt\}/g, "x")).host;
  } catch {
    return null;
  }
}
