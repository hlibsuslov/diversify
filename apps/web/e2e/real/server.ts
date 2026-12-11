import { CHAIN_STABLES, type Strategy } from "@diversify/shared";
import { expect, type Page } from "@playwright/test";

/** The simulator's stablecoin: what a new strategy on it pays with. */
export const MOCK_USD = CHAIN_STABLES.mock[0]!.address;

/** API calls made with the page's session cookie, the way the panel makes them. */
export async function api<T>(page: Page, method: "GET" | "POST", path: string, data?: unknown): Promise<T> {
  const res = await page.request.fetch(path, { method, ...(data !== undefined && { data }) });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

export async function strategyNamed(page: Page, name: string): Promise<Strategy> {
  const found = (await api<Strategy[]>(page, "GET", "/api/strategies")).find((s) => s.name === name);
  if (!found) throw new Error(`No strategy named ${name}`);
  return found;
}

/** Simulates a deposit of `usd` mUSD to a wallet: the simulator chain receives it and the server scans it at once. */
export async function simulateDeposit(page: Page, walletId: string, usd: number): Promise<{ id: string }> {
  const { items } = await api<{ items: { address: string; decimals: number }[] }>(page, "GET", `/api/tokens?chain=mock&q=mUSD`);
  const decimals = items.find((token) => token.address === MOCK_USD)?.decimals;
  if (decimals === undefined) throw new Error("The simulator has no mUSD token");
  return api(page, "POST", "/api/deposits/simulate", { walletId, asset: MOCK_USD, amount: (BigInt(usd) * 10n ** BigInt(decimals)).toString() });
}
