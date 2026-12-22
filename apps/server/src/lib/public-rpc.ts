/**
 * The free public Solana endpoints this engine knows: the defaults (config.ts). Any other endpoint of the list is the owner's own, whose
 * quota is kept for what somebody waits for (RpcPool).
 */
export const PUBLIC_SOLANA_RPC = {
  mainnet: ["https://solana.publicnode.com", "https://api.mainnet-beta.solana.com"],
  devnet: ["https://api.devnet.solana.com"],
};

const HOSTS = new Set(Object.values(PUBLIC_SOLANA_RPC).flatMap((urls) => urls.map((u) => new URL(u).hostname)));

export function isPublicRpc(url: string): boolean {
  return URL.canParse(url) && HOSTS.has(new URL(url).hostname);
}
