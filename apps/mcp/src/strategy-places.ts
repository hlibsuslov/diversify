import { z } from "zod";
import { type Strategy, Wallet } from "@diversify/shared";
import type { DiversifyClient } from "./client.ts";
import { untrusted } from "./format.ts";

/** Where a strategy's deposits land and its purchases go, in words: the engine picks a wallet nobody named, and the human has to hear of it. */

interface Place {
  chain: string;
  walletId: string;
  address: string;
  /** Its name and whose it was before; null when the wallets couldn't be read. */
  wallet: Wallet | null;
}

/** The strategy's wallets, one per chain. Never a reason to fail: what it describes is saved already. */
export async function placesOf(api: DiversifyClient, s: Strategy): Promise<Place[]> {
  const wallets = await api.get("/api/wallets", z.array(Wallet)).catch(() => []);
  const wallet = (id: string) => wallets.find((w) => w.id === id) ?? null;
  if (s.lanes.length > 0) return s.lanes.map((l) => ({ ...l, wallet: wallet(l.walletId) }));
  const own = wallet(s.walletId);
  return own ? [{ chain: own.chain, walletId: own.id, address: own.address, wallet: own }] : [];
}

export const depositPlacesText = (s: Strategy, places: readonly Place[]): string =>
  places.length > 0 ? `Deposits go to ${places.map((p) => `${p.address} on ${p.chain} [wallet ${p.walletId}]`).join(", ")}` : `Its wallet is ${s.walletId}`;

/** Where what it buys ends up, whole addresses: this is what the human confirms. */
export function purchasesText(s: Strategy, stay: string): string {
  if (s.destination.mode === "hold") return `stays ${stay}`;
  return `goes to ${[s.destination.address, ...Object.values(s.destination.family ?? {})].join(", ")}`;
}

/** Both in one sentence, for the moment the strategy is switched on. */
export const placesText = async (api: DiversifyClient, s: Strategy): Promise<string> =>
  ` ${depositPlacesText(s, await placesOf(api, s))}; what it buys ${purchasesText(s, "there")}.`;

/** The wallets the engine picked, by name, with whose they were before; empty when there is none. */
export function notChosenText(picked: readonly Place[]): string {
  if (picked.length === 0) return "";
  const each = picked.map(({ walletId, wallet, chain, address }) => {
    const last = wallet?.use?.before[0];
    const had = last ? `, before that of ${untrusted(last.name, 60)} until ${last.until.slice(0, 10)}` : "";
    return `wallet ${walletId} (${wallet ? untrusted(wallet.label, 40) : `${address} on ${chain}`}${had})`;
  });
  return `NOT CHOSEN BY THE HUMAN: ${each.join(", ")}: the engine picked ${each.length > 1 ? "them" : "it"}, because none was named.`;
}
