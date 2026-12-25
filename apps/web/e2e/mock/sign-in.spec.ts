import type { Page } from "@playwright/test";
import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { MOCK_WALLET } from "../support/mock.ts";
import { installWallet } from "../support/wallet.ts";

/**
 * From now on the mock answers as a server whose session ran out, until a sign-in is verified; Activity is opened in the same
 * moment, before a request of the page left behind can find out first.
 */
async function endSessionOpeningActivity(page: Page, { vaultLocked = false } = {}): Promise<void> {
  await page.evaluate((vaultLocked) => {
    const mock = window.fetch;
    let gone = true;
    const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    window.fetch = (input, init) => {
      const url = String(input);
      if (url === "/api/auth/verify") gone = false;
      if (gone && url === "/api/auth/session")
        return Promise.resolve(answer(200, { authenticated: false, address: null, kind: null, authMode: "wallet", setupRequired: false }));
      if (gone && !url.startsWith("/api/auth/")) return Promise.resolve(answer(401, { error: "unauthorized", message: "Sign in required" }));
      // The server restarted meanwhile: its vault is locked, and saying so takes it a moment.
      if (vaultLocked && url === "/api/vault")
        return new Promise((resolve) => setTimeout(resolve, 1500))
          .then(() => mock(input, init))
          .then(async (res) => answer(200, { ...(await res.json()), unlocked: false }));
      return mock(input, init);
    };
    [...document.querySelectorAll<HTMLElement>('nav a[href="/activity"]')].find((link) => link.offsetParent !== null)!.click();
  }, vaultLocked);
}

test("sign-in: one button for the wallet, a refusal in the wallet explained, then the page", async ({ page }) => {
  let refuse = true;
  await installWallet(page, {
    ...MOCK_WALLET,
    sign: async (message) => {
      if (refuse) throw new Error("User rejected the request");
      return MOCK_WALLET.sign(message);
    },
  });
  await page.goto("/wallets?mock=signin");
  const button = page.getByRole("button", { name: t("auth.signIn.with", { wallet: MOCK_WALLET.name }) });
  await button.click();
  await expect(page.getByRole("alert")).toContainText(t("auth.signIn.errorTitle.rejected"));
  refuse = false;
  await button.click();
  await expectCurrentPage(page, "wallets");
});

test("sign-in and unlock are one path: who is signed in, the password, then the page that was asked for", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/activity?mock=signin,vault-locked");
  await page.getByRole("button", { name: MOCK_WALLET.name }).click();
  await expect(page.getByText(t("auth.vault.signedInAs"))).toBeVisible();
  const password = page.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await expect(password).toBeFocused();
  await password.fill("Correct-Horse-Battery-9");
  await page.keyboard.press("Enter");
  await expectCurrentPage(page, "activity");
});

test("a session that ends in the middle of work says so, and signing in returns to the same page", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/strategies");
  await expectCurrentPage(page, "strategies");
  await endSessionOpeningActivity(page);
  await expect(page.getByRole("heading", { name: t("auth.signIn.endedTitle") })).toBeVisible();
  // The screen says it once: no pile of "Sign in required" messages over it.
  await expect(page.getByText("Sign in required")).toHaveCount(0);
  await page.getByRole("button", { name: MOCK_WALLET.name }).click();
  await expectCurrentPage(page, "activity");
  await expect(page).toHaveURL(/\/activity$/);
});

test("signing in again shows nothing from before: a vault locked meanwhile asks for its password first", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/strategies");
  await expectCurrentPage(page, "strategies");
  await endSessionOpeningActivity(page, { vaultLocked: true });
  const ended = page.getByRole("heading", { name: t("auth.signIn.endedTitle") });
  await expect(ended).toBeVisible();
  await page.getByRole("button", { name: MOCK_WALLET.name }).click();
  await expect(ended).toBeHidden();
  // Asked once, while the vault's answer is on its way: the page read under the former session is not back.
  expect(await page.getByRole("navigation").count()).toBe(0);
  await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeVisible();
});

test("help for a lost wallet: the command that lets a new owner in", async ({ page }) => {
  await page.goto("/?mock=signin");
  const help = page.getByRole("button", { name: t("auth.signIn.help") });
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await help.click();
  await expect(page.getByText(/reset-owner/)).toBeVisible();
});

test("account: other browsers can be signed out; a newer one takes the master password", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  await page.goto("/settings/account");
  const region = page.getByRole("region", { name: t("settings.account.sessionTitle") });
  await expect(region.getByRole("listitem")).toHaveCount(3);
  await expect(region.getByRole("listitem").first()).toContainText(t("settings.account.thisBrowser"));
  const phone = t("settings.account.browserOn", { browser: "Safari", system: "iOS" });
  await region.getByRole("button", { name: t("settings.account.signOutOf", { name: phone }) }).click();
  await expect(region.getByRole("listitem")).toHaveCount(2);
  await page.reload();
  await region.getByRole("button", { name: t("settings.account.signOutOthers") }).click();
  const dialog = page.getByRole("dialog");
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await password.fill("wrong");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await password.fill("Correct-Horse-Battery-9");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(region.getByRole("listitem")).toHaveCount(1);
});

test("account: a terminal is let in by its code and the master password", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/40[14]/);
  await page.goto("/settings/account");
  const region = page.getByRole("region", { name: t("settings.terminal.title") });
  const code = region.getByLabel(t("settings.terminal.code"));
  await code.fill("ZZZZ-ZZZZ");
  await expect(region.getByText(t("settings.terminal.unknownCode"))).toBeVisible();
  // The link the terminal prints fills the code in, and only that.
  await page.goto("/settings#");
  await page.goto("/settings/account#terminal=BCDF-GHJK");
  await expect(code).toHaveValue("BCDFGHJK");
  await expect(page).not.toHaveURL(/BCDF/);
  await expect(region.getByRole("button", { name: t("settings.terminal.next") })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("192.168.1.20");
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await password.fill("wrong");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await password.fill("Correct-Horse-Battery-9");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(region.getByRole("status")).toHaveText(t("settings.terminal.done", { name: "owner@laptop" }));
  await expect(page.getByRole("region", { name: t("settings.account.sessionTitle") })).toContainText("diversify CLI");
});

test("account: adding a sign-in wallet asks for the master password, and so does removing it", async ({ page, consoleGuard }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/settings/account");
  await page.getByRole("button", { name: t("auth.wallets.add") }).click();
  const wallet = page.getByRole("button", { name: MOCK_WALLET.name });
  await expect(wallet).toBeDisabled();
  const password = page.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  consoleGuard.allow(/401/);
  await password.fill("wrong");
  await wallet.click();
  await expect(page.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await expect(password).toBeFocused();
  await password.fill("Correct-Horse-Battery-9");
  await wallet.click();
  await expect(page.getByText(t("auth.wallets.linked"))).toBeVisible();
  await expect(password).toHaveCount(0);

  await page.getByRole("button", { name: t("auth.wallets.unlink"), exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(password).toBeFocused();
  await password.fill("wrong");
  await page.keyboard.press("Enter");
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await password.fill("Correct-Horse-Battery-9");
  await dialog.getByRole("button", { name: t("auth.wallets.unlink") }).click();
  await expect(page.getByText(t("auth.wallets.unlinked"))).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: t("auth.wallets.unlink"), exact: true })).toHaveCount(0);
});
