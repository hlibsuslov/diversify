import { stockCompany } from "@diversify/shared";
import type { MintControls } from "../../chains/types.ts";
import { fetchListedContracts, type CoinGeckoOptions, type ListedContract } from "./coingecko.ts";
import { cleanText, type ProviderOptions } from "./http.ts";
import type { StockSeed } from "./tokenLists.ts";

/**
 * Backpack Securities' tokenized stocks and ETFs on Solana (ADR 0027). The issuer publishes no list that can be read without a key
 * (Sunrise's API is by request), so a mint is taken only when two things agree:
 *
 * 1. CoinGecko lists it as the Solana contract of a coin whose id ends in "-backpack-securities" (78 on 2026-12-25);
 * 2. the mint itself, read on chain, is a Token-2022 mint whose freeze authority is the issuer's key, and calls itself by the same
 *    ticker.
 *
 * Neither is enough alone. Anyone can create a mint and name any key as its authority, so the key proves nothing without CoinGecko's
 * address; and Jupiter's "backpack" tag, which carries 31 more mints, is not one of the sources placement rule 1 names.
 */

/**
 * Freeze authority, permanent delegate, pause authority and metadata update authority of every mint (78 of 78 read through
 * api.mainnet-beta.solana.com on 2026-12-25). Sunrise's page on SPCX names it as that mint's update authority
 * (docs.sunrise.xyz, "Listed assets", read 2026-12-25).
 */
export const BACKPACK_AUTHORITY = "2cVYpagTt7ZGc3mmTXBa7fAznUtx5DUu6aCq8uVDaf4a";
/** How CoinGecko's id names these tokens: "tesla-backpack-securities". The exchange's own coin is "backpack". */
export const BACKPACK_COINGECKO_ID = /-backpack-securities$/;
/** A US ticker with an optional share class (BRK.B): the engine's stock rules know only the US market. */
const US_TICKER = /^[A-Z][A-Z0-9]{0,5}(\.[A-Z])?$/;

export interface BackpackOptions extends ProviderOptions {
  /** Each mint's controls as the chain says them now (ChainDriver.getMintControls). */
  readMints: (mints: readonly string[]) => Promise<Map<string, MintControls>>;
  coingecko?: CoinGeckoOptions;
  /** Told every contract CoinGecko lists that is not taken, with why. */
  onRefused?: (text: string) => void;
}

/** Why a mint CoinGecko lists is not Backpack's token by what the chain says, or null. */
function refusal(listed: ListedContract, mint: MintControls | undefined): string | null {
  if (!mint) return "not a token mint";
  if (!mint.token2022 || mint.freezeAuthority !== BACKPACK_AUTHORITY) return "its freeze authority is not the issuer's key";
  // The issuer's key holds every control it has; a mint another key can move or pause is not what was measured.
  for (const other of [mint.permanentDelegate, mint.pauseAuthority]) if (other !== null && other !== BACKPACK_AUTHORITY) return "another key controls it";
  if (!US_TICKER.test(listed.symbol.toUpperCase())) return "not a US ticker";
  if (mint.symbol?.toUpperCase() !== listed.symbol.toUpperCase()) return `the mint calls itself ${cleanText(mint.symbol ?? "nothing", 16)}`;
  return null;
}

/**
 * The seeds of the contracts both sources agree on. A paused mint is halted; the multiplier is the mint's own (shares per token,
 * ADR 0010). Pure.
 */
export function backpackSeeds(listed: readonly ListedContract[], mints: ReadonlyMap<string, MintControls>): { seeds: StockSeed[]; refused: string[] } {
  const seeds: StockSeed[] = [];
  const refused: string[] = [];
  for (const c of listed) {
    const mint = mints.get(c.address);
    const why = refusal(c, mint);
    if (why !== null || !mint) {
      refused.push(`${c.symbol.toUpperCase()} at ${c.address} (${why})`);
      continue;
    }
    const ticker = c.symbol.toUpperCase();
    const company = stockCompany(ticker) ?? (c.name.replace(/\s*\(Backpack Securities\)\s*$/i, "").trim() || ticker);
    seeds.push({
      chain: "solana",
      address: c.address,
      symbol: ticker,
      name: `${company} (Backpack Securities)`,
      decimals: mint.decimals,
      logoUrl: null,
      source: "backpack",
      verified: true,
      tags: ["stock", "backpack"],
      stock: { provider: "backpack", ticker, isin: null, halted: mint.paused, multiplier: mint.multiplier?.current ?? null },
    });
  }
  return { seeds, refused };
}

/**
 * Every Backpack Securities token both sources agree on, as stock seeds. All or nothing: when CoinGecko's list or the chain can't be
 * read it returns [] and reports through `opts.onError`, so the caller keeps what it knows and takes nothing new. Never throws.
 */
export async function fetchBackpackStocks(opts: BackpackOptions): Promise<StockSeed[]> {
  const listed = await fetchListedContracts("solana", BACKPACK_COINGECKO_ID, { ...opts.coingecko, onError: (m) => opts.onError?.(m) });
  if (!listed) return [];
  let mints: Map<string, MintControls>;
  try {
    mints = await opts.readMints(listed.map((c) => c.address));
  } catch (err) {
    opts.onError?.(`the mints could not be read on Solana: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
  const { seeds, refused } = backpackSeeds(listed, mints);
  for (const text of refused) opts.onRefused?.(text);
  return seeds;
}
