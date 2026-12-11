import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { TestWallet } from "../support/wallet.ts";

/**
 * The private keys of anvil's (Foundry) default test accounts #0 and #1. They are published in Foundry's docs and
 * printed by every `anvil` start: public test keys that must never hold funds anywhere. Used here only to sign in to a
 * throwaway server on the simulator chain.
 */
const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const ANVIL_KEY_1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

interface Account {
  address: `0x${string}`;
  signMessage(args: { message: { raw: `0x${string}` } }): Promise<`0x${string}`>;
}
// viem is what the server verifies sign-in signatures with; the tests take the same copy from the server package
// instead of adding it to the panel's dependencies.
const { privateKeyToAccount } = createRequire(resolve(import.meta.dirname, "../../../server/package.json"))("viem/accounts") as {
  privateKeyToAccount(key: `0x${string}`): Account;
};

const owner = privateKeyToAccount(ANVIL_KEY_0);
const other = privateKeyToAccount(ANVIL_KEY_1);

/** personal_sign: the panel sends the message as hex of its UTF-8 bytes, which is what `raw` signs. */
const signer = (account: Account) => (messageHex: `0x${string}`) => account.signMessage({ message: { raw: messageHex } });

/** The wallet that becomes the owner (anvil #0). */
export const OWNER: TestWallet = { name: "E2E Wallet", address: owner.address, sign: signer(owner) };
/** A second wallet that never got the setup code (anvil #1). */
export const STRANGER: TestWallet = { name: "E2E Wallet", address: other.address, sign: signer(other) };
/** Claims the owner's address but signs with another key. */
export const IMPOSTOR: TestWallet = { name: "E2E Wallet", address: owner.address, sign: signer(other) };
