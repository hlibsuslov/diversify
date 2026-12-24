// What the pictures say about the code is read from the code: a new chain, exchange or key scope changes them by itself.
import { ApiKeyScope, CHAINS } from "../../packages/shared/src/index.ts";

const EXCHANGES = { uniswap: "Uniswap", pancake: "PancakeSwap", jupiter: "Jupiter" };

/** "uniswap-v3", "uniswap-v2" as "Uniswap V3 · V2". */
function exchanges(dexes) {
  const versions = new Map();
  for (const dex of dexes) {
    const [name, version] = dex.split("-");
    if (!EXCHANGES[name]) throw new Error(`Name the exchange "${name}" in scripts/diagrams/facts.mjs`);
    versions.set(name, [...(versions.get(name) ?? []), ...(version ? [version.toUpperCase()] : [])]);
  }
  return [...versions].map(([name, v]) => [EXCHANGES[name], v.join(" · ")].filter(Boolean).join(" ")).join(", ");
}

/** The chains real money is on. */
export const chains = Object.values(CHAINS)
  .filter((c) => !c.testnet)
  .map((c) => ({ name: c.name, exchanges: exchanges(c.dexes) }));

export const keyScopes = [...ApiKeyScope.options];
