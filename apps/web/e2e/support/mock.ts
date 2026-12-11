import { expect, type Page } from "@playwright/test";
import { t } from "./i18n.ts";
import type { TestWallet } from "./wallet.ts";

/** The dev mock checks no signature, so the wallet signs with a placeholder. */
export const MOCK_WALLET: TestWallet = {
  name: "E2E Wallet",
  address: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
  sign: async () => `0x${"11".repeat(65)}`,
};

/** The recovery phrase as the word grid shows it, in order. */
export async function words(page: Page): Promise<string[]> {
  const items = page.getByRole("list", { name: t("wallets.security.seed.gridLabel") }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  return (await items.allInnerTexts()).map((text) => text.trim().split(/\s+/).at(-1) ?? "");
}
