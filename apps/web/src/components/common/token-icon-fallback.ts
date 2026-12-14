import type { ComponentType } from "react";

type IconComponent = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background"; className?: string }>;
type Loader = () => Promise<{ default: IconComponent }>;

/**
 * Fallback for a chain's coin when the server's icon does not come: the web3icons mark for its symbol. Only ever asked with a
 * coin's symbol (see markSymbol), never a token's. Each entry is its own lazy chunk, so nothing loads unless it is needed.
 */
const LOADERS: Record<string, Loader> = {
  ETH: () => import("@web3icons/react/icons/tokens/TokenETH"),
  BNB: () => import("@web3icons/react/icons/tokens/TokenBNB"),
  SOL: () => import("@web3icons/react/icons/tokens/TokenSOL"),
  USDC: () => import("@web3icons/react/icons/tokens/TokenUSDC"),
  USDT: () => import("@web3icons/react/icons/tokens/TokenUSDT"),
  DAI: () => import("@web3icons/react/icons/tokens/TokenDAI"),
  LINK: () => import("@web3icons/react/icons/tokens/TokenLINK"),
  UNI: () => import("@web3icons/react/icons/tokens/TokenUNI"),
  AAVE: () => import("@web3icons/react/icons/tokens/TokenAAVE"),
  CAKE: () => import("@web3icons/react/icons/tokens/TokenCAKE"),
  JUP: () => import("@web3icons/react/icons/tokens/TokenJUP"),
  PEPE: () => import("@web3icons/react/icons/tokens/TokenPEPE"),
  SHIB: () => import("@web3icons/react/icons/tokens/TokenSHIB"),
  WBTC: () => import("@web3icons/react/icons/tokens/TokenWBTC"),
  XVS: () => import("@web3icons/react/icons/tokens/TokenXVS"),
};
const ALIAS: Record<string, string> = { WETH: "ETH", WBNB: "BNB", WSOL: "SOL" };

export function fallbackIconLoader(symbol: string | null | undefined): Loader | null {
  if (!symbol) return null;
  const s = symbol.toUpperCase();
  return LOADERS[ALIAS[s] ?? s] ?? null;
}
