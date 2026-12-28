import { CHAINS, COW_VENUE, type Capabilities, type ChainKey, type Settings } from "@diversify/shared";
import type { App } from "../app.ts";

/**
 * What GET /api/capabilities says of each venue. Read by agents and the command line; the panel words a venue by its id.
 */

/** A venue of a chain: whether the settings let a buy go through it, and what it is. */
type VenueRow = Capabilities["chains"][number]["venues"][number];
type VenueSettings = Settings["venues"];

function solanaVenues({ jupiterOrder }: VenueSettings): VenueRow[] {
  return [
    { id: "jupiter-metis", executable: true, note: "Jupiter Swap API: AMM and aggregator routes, checked and signed here" },
    {
      id: "jupiter-order",
      executable: jupiterOrder.enabled,
      note: jupiterOrder.enabled
        ? `Jupiter Swap API V2 /order + /execute: RFQ market makers (JupiterZ; Ondo tokens trade there in market hours). Used when it pays at least ${jupiterOrder.minAdvantageBps / 100}% more than Metis and its transaction passes the order guard; bought to the wallet, forwarded afterwards if need be`
        : "Jupiter Swap API V2 /order (formerly Ultra): quotes only until venues.jupiterOrder is turned on in Settings. OKX and DFlow routes are never used: their transactions can't be verified",
    },
  ];
}

function uniswapVenue({ uniswapApi }: VenueSettings, keyed: boolean): VenueRow {
  const note = !keyed
    ? "Uniswap Trading API: not connected (needs DIVERSIFY_UNISWAP_API_KEY)"
    : uniswapApi.enabled
      ? `Uniswap Trading API classic routes (V2/V3 pools) through the Universal Router, used when they pay at least ${uniswapApi.minAdvantageBps / 100}% more than the on-chain routes; exact-amount approvals, bought to the wallet. UniswapX is quoted only`
      : "Uniswap Trading API: quotes only until venues.uniswapApi is turned on in Settings; UniswapX is never executed";
  return { id: "uniswap-api", executable: keyed && uniswapApi.enabled, note };
}

function kyberVenue({ kyberswap }: VenueSettings): VenueRow {
  return {
    id: "kyberswap",
    executable: kyberswap.enabled,
    note: kyberswap.enabled
      ? `KyberSwap aggregator (pools and market makers) through its pinned router, used when it pays at least ${kyberswap.minAdvantageBps / 100}% more than the on-chain routes; exact-amount approvals, bought to the wallet`
      : "KyberSwap aggregator: quotes only until venues.kyberswap is turned on in Settings",
  };
}

const COW_ROW: VenueRow = {
  id: COW_VENUE,
  executable: false,
  note: "CoW Protocol: a price to compare with (its solvers reach market makers no pool shows). Nothing can be bought there from here and no setting changes that; for tokenized stocks it can't verify its price itself",
};

/** Each venue covers the chains it has a router pinned for, or is asked about; the Trading API also needs its key to be available at all. */
export function venuesOf(app: App, chain: ChainKey): VenueRow[] {
  const { kind, dexes } = CHAINS[chain];
  const settings = app.store.getSettings().venues;
  if (kind === "solana") return solanaVenues(settings);
  if (kind === "mock") return [{ id: "simulator", executable: true, note: "in-memory pools, no real funds" }];
  return [
    ...dexes.map((d) => ({ id: d, executable: true, note: "on-chain quoter, router pinned in code" })),
    ...(app.chains.uniswapRouterPinned(chain) ? [uniswapVenue(settings, Boolean(app.config.uniswapApiKey))] : []),
    ...(app.chains.kyberRouterPinned(chain) ? [kyberVenue(settings)] : []),
    ...(app.chains.cowPriced(chain) ? [COW_ROW] : []),
  ];
}
