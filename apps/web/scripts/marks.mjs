// The real marks of the showcase's assets, for the pictures only: scripts/capture-screens.mjs answers the panel's icon requests with
// them. A stock or a fund has a file from its issuer (scripts/fetch-marks.mjs), everything else a component of @web3icons/react.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CHAIN_STABLES } from "@diversify/shared";
import { SHOWCASE_TOKENS } from "../src/dev/showcase-tokens.ts";

const NATIVE = { ethereum: "ETH", bsc: "BNB", solana: "SOL" };
/** Where the library's name for a mark is not the token's symbol. */
const DRAWN_AS = { WETH: "ETH", WBNB: "BNB" };

async function drawn(symbol) {
  const { default: Mark } = await import(`@web3icons/react/icons/tokens/Token${(DRAWN_AS[symbol] ?? symbol).toUpperCase()}`);
  return { contentType: "image/svg+xml", body: renderToStaticMarkup(createElement(Mark, { size: 96, variant: "background" })) };
}

/**
 * The mark for `/api/icons/<chain>/<asset>`, or null when there is none. A token is found by its contract (the showcase's own list, the pinned
 * stablecoins), never by its symbol, so another token cannot borrow a mark by its name.
 */
export async function markFor(chain, asset) {
  if (asset === "native") return NATIVE[chain] ? drawn(NATIVE[chain]) : null;
  const here = (t) => t.address === (chain === "solana" ? asset : asset.toLowerCase());
  const token = SHOWCASE_TOKENS.find((t) => t.chain === chain && here(t)) ?? CHAIN_STABLES[chain]?.find(here);
  if (!token) return null;
  if (!token.stock) return drawn(token.symbol);
  return { contentType: "image/png", body: await readFile(path.join(import.meta.dirname, "marks", `${token.symbol}.png`)) };
}
