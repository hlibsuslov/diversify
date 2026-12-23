import { privateKeyToAddress } from "viem/accounts";
import { afterEach, vi } from "vitest";
import { deriveEvmKey, mnemonicToSeed } from "../../src/vault/hd.ts";
import { addWallet, boot, importSeed, initVault, type Rig } from "./helpers.ts";

export const EVM0 = "0x9858effd232b4033e47d90003d41ec34ecaeda94";
export const EVM1 = "0x6fac4d18c912343bf86fa7049364dd4e424ab9c0";
export const EVM2 = "0xb6716976a3ebe8d39aceb04372f22ff8e6802d7a";
export const EVM3 = "0xf3f50213c1d2e255e4b2bad430f8a38eef8d718e";
export const EVM0_KEY = "0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727";
export const EVM1_KEY = "0x9a983cb3d832fbde5ab49d692b7a8bf5b5d232479c99333d0fc8e1d21f1b55b6";
export const SOL0 = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
export const SOL1 = "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb";
export const SOL2 = "7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm";
/** First 32 bytes (the ed25519 seed) of the Solana key at index 1. */
export const SOL1_SEED = "ba5e7b6e3680b4eb81db8e54c8e466b2e9a899355888403355d858ab985d2fc4";

export type SeedPhrase = { mnemonic: string };
export type RevealedKey = { privateKey: string; format: "hex" | "base58" };

export const rigs: Rig[] = [];
/** A booted app. By default its vault is created (and unlocked); `seed` also imports that phrase. */
export async function fresh(opts: { vault?: boolean; seed?: string } = {}): Promise<Rig> {
  const rig = await boot();
  rigs.push(rig);
  if (opts.vault !== false) await initVault(rig);
  if (opts.seed !== undefined) await importSeed(rig, opts.seed);
  return rig;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(rigs.splice(0).map((r) => r.close()));
});

export const derive = (rig: Rig, chain: string) => addWallet(rig, { mode: "derive", chain });
export const audit = (rig: Rig) => rig.app.store.listEvents({ type: "vault.audit", limit: 100 });
export const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

/** The Ethereum address of the first account a strategy can get from this phrase (index 1; index 0 is reserved). */
export function addressFromPhrase(mnemonic: string): string {
  return privateKeyToAddress(`0x${hex(deriveEvmKey(mnemonicToSeed(mnemonic), 1))}`).toLowerCase();
}

/** Everything a half-finished password change could have touched. */
export function snapshotState(rig: Rig) {
  return {
    header: rig.app.store.getKv("vault"),
    seed: rig.app.store.getKv("vault.seed"),
    secrets: rig.wallets().map((w) => [w.id, w.secret ? hex(w.secret) : null]),
  };
}
