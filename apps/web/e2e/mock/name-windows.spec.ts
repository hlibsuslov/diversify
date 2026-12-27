import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The windows in which something is named or typed (components/common/window-form.tsx): one family.
const mood = (dialog: Locator, is: string) => expect(dialog.locator("[data-mascot]")).toHaveAttribute("data-mascot", is);

test("name windows: a wallet is renamed with the keyboard alone", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.actions", { label: "Main deposits" }) }).click();
  await page.getByRole("menuitem", { name: t("wallets.card.rename") }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.card.renameTitle") });
  const name = dialog.getByRole("textbox", { name: t("wallets.card.renameLabel") });
  await expect(name).toBeFocused();
  await mood(dialog, "login");
  // The old name is selected: typing replaces it.
  await page.keyboard.type("Savings");
  await expect(name).toHaveValue("Savings");
  await mood(dialog, "sign");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t("wallets.card.renamed", { label: "Savings" }))).toBeVisible();
});

test("name windows: a menu that is slow to go does not take the focus from the window it opened", async ({ page }) => {
  await page.goto("/wallets");
  // The menu leaves long after the window is there, as on a busy computer.
  await page.addStyleTag({ content: "[data-slot=dropdown-menu-content][data-state=closed] { animation-duration: 900ms !important }" });
  await page.getByRole("button", { name: t("wallets.card.actions", { label: "Main deposits" }) }).click();
  await page.getByRole("menuitem", { name: t("wallets.card.rename") }).click();
  const name = page.getByRole("dialog", { name: t("wallets.card.renameTitle") }).getByRole("textbox", { name: t("wallets.card.renameLabel") });
  await expect(name).toBeFocused();
  await page.keyboard.type("Sav");
  await expect(page.locator("[data-slot=dropdown-menu-content]")).toHaveCount(0);
  await page.keyboard.type("ings");
  await expect(name).toHaveValue("Savings");
});

test("name windows: a new wallet; it looks away from a private key, whose error stands under it", async ({ page }) => {
  await page.goto("/wallets");
  await page
    .getByRole("button", { name: t("wallets.create.add") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("wallets.create.add") });
  const name = dialog.getByLabel(t("wallets.create.label"), { exact: true });
  await expect(name).toBeFocused();
  await mood(dialog, "login");
  await name.fill("Old one");
  await mood(dialog, "sign");
  await dialog.getByRole("radio", { name: t("wallets.create.tabImport") }).click();
  const key = dialog.getByLabel(t("wallets.create.privateKey"), { exact: true });
  await key.fill("short");
  await mood(dialog, "shy");
  await key.press("Enter");
  await expect(key).toHaveAttribute("aria-invalid", "true");
  await expect(key).toHaveAccessibleDescription(/32/);
  // Another way to add one: the key is gone with its field.
  await dialog.getByRole("radio", { name: t("wallets.create.tabGenerate") }).click();
  await mood(dialog, "sign");
  await name.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t("wallets.create.added", { label: "Old one" }))).toBeVisible();
});

test("name windows: a token by its address; a wrong one is said under the field", async ({ page }) => {
  await page.goto("/strategies/tokens");
  await page.getByRole("button", { name: t("tokens.import.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("tokens.import.title") });
  const address = dialog.getByLabel(t("tokens.import.address"), { exact: true });
  await expect(address).toBeFocused();
  await mood(dialog, "login");
  await address.fill("0x123");
  await mood(dialog, "sign");
  await address.press("Enter");
  await expect(address).toHaveAccessibleDescription(t("tokens.import.invalid", { chain: "Ethereum" }));
});

test("name windows: the mascot writes a basket's name and looks away from an endpoint that may hold a key", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const basket = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await mood(basket, "login");
  await basket.getByLabel(t("baskets.dialog.name"), { exact: true }).fill("Blue chips");
  await mood(basket, "sign");

  await page.goto("/settings/connections");
  await page
    .getByRole("button", { name: new RegExp(`^${t("settings.connections.change")}`) })
    .first()
    .click();
  const rpc = page.getByRole("dialog");
  await mood(rpc, "rest");
  await rpc.getByLabel(t("settings.connections.rpcDialog.addLabel")).fill("https://rpc.example.org/key-1");
  await mood(rpc, "shy");
});
