/**
 * Real logos for the mock, where the repository has them: coins from @web3icons/react, shares and funds from their issuers' own files
 * (scripts/marks, see its sources.json). Anything else gets the panel's own fallback, the letters of its ticker. Only in `vite --mode mock`.
 */
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AAVE from "@web3icons/react/icons/tokens/TokenAAVE";
import BNB from "@web3icons/react/icons/tokens/TokenBNB";
import CAKE from "@web3icons/react/icons/tokens/TokenCAKE";
import ETH from "@web3icons/react/icons/tokens/TokenETH";
import JUP from "@web3icons/react/icons/tokens/TokenJUP";
import LINK from "@web3icons/react/icons/tokens/TokenLINK";
import PAXG from "@web3icons/react/icons/tokens/TokenPAXG";
import PEPE from "@web3icons/react/icons/tokens/TokenPEPE";
import SHIB from "@web3icons/react/icons/tokens/TokenSHIB";
import SOL from "@web3icons/react/icons/tokens/TokenSOL";
import UNI from "@web3icons/react/icons/tokens/TokenUNI";
import USDC from "@web3icons/react/icons/tokens/TokenUSDC";
import USDT from "@web3icons/react/icons/tokens/TokenUSDT";
import XAUT from "@web3icons/react/icons/tokens/TokenXAUT";
import XVS from "@web3icons/react/icons/tokens/TokenXVS";

type Mark = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background" }>;
const COINS: Record<string, Mark> = { AAVE, BNB, WBNB: BNB, CAKE, ETH, WETH: ETH, JUP, LINK, PAXG, PEPE, SHIB, SOL, UNI, USDC, USDT, XAUT, XVS };

const FILES = import.meta.glob<string>("../../scripts/marks/*.png", { eager: true, query: "?url", import: "default" });
const SHARES = Object.fromEntries(Object.entries(FILES).map(([path, url]) => [/([A-Z]+)(?:on|x)\.png$/.exec(path)?.[1] ?? path, url]));

/** Metal tokens are filed by their issuer. */
const GOLD: Record<string, string> = { paxos: "PAXG", tether: "XAUT" };

const drawn = new Map<string, string>();

/** The logo of a mock token, or null when there is none of it here. */
export function mockMark(asset: string, symbol: string): string | null {
  // A catalog row that the mock's token list doesn't hold is told by its id ("mock-etf:SPY").
  const id = asset.startsWith("mock-") ? (asset.split(":").at(-1) ?? "") : null;
  const seed = id && (GOLD[id] ?? id.toUpperCase());
  const share = SHARES[seed ?? symbol.replace(/(?:on|x|B)$/, "")];
  if (share) return share;
  const coin = COINS[(seed ?? symbol).toUpperCase()];
  if (!coin) return seed === null ? null : "data:,";
  const known = drawn.get(seed ?? symbol);
  if (known) return known;
  const svg = `data:image/svg+xml;utf8,${encodeURIComponent(renderToStaticMarkup(createElement(coin, { size: 96, variant: "background" })))}`;
  drawn.set(seed ?? symbol, svg);
  return svg;
}
