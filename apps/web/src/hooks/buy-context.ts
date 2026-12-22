import { createContext, useContext } from "react";

/** One buy when no strategy says how large its batches are, USD. */
export const DEFAULT_BUY_USD = 5;

/** The buy every cost and grade below is worked out for, and the strategy whose fees it pays. A basket's editor sets its own. */
export interface BuySize {
  buyUsd: number;
  strategyId?: string | undefined;
}
export const BuyContext = createContext<BuySize>({ buyUsd: DEFAULT_BUY_USD });
export const useBuySize = (): BuySize => useContext(BuyContext);
