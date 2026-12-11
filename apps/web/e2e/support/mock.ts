import type { TestWallet } from "./wallet.ts";

/** The dev mock checks no signature, so the wallet signs with a placeholder. */
export const MOCK_WALLET: TestWallet = {
  name: "E2E Wallet",
  address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
  sign: async () => `0x${"11".repeat(65)}`,
};
