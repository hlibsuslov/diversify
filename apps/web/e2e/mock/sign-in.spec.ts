import type { Page } from "@playwright/test";
import { expectCurrentPage, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { MOCK_WALLET } from "../support/mock.ts";
import { installWallet } from "../support/wallet.ts";

/** From now on the mock answers as a server whose session ran out, until a sign-in is verified. */
async function endSession(page: Page): Promise<void> {
  await page.evaluate(() => {
    const mock = window.fetch;
    let gone = true;
    const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    window.fetch = (input, init) => {
      const url = String(input);
      if (url === "/api/auth/verify") gone = false;
      if (gone && url === "/api/auth/session")
        return Promise.resolve(answer(200, { authenticated: false, address: null, kind: null, authMode: "wallet", setupRequired: false }));
      if (gone && !url.startsWith("/api/auth/")) return Promise.resolve(answer(401, { error: "unauthorized", message: "Sign in required" }));
      return mock(input, init);
    };
  });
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
  await endSession(page);
  await goTo(page, "activity").catch(() => undefined);
  await expect(page.getByRole("heading", { name: t("auth.signIn.endedTitle") })).toBeVisible();
  // The screen says it once: no pile of "Sign in required" messages over it.
  await expect(page.getByText("Sign in required")).toHaveCount(0);
  await page.getByRole("button", { name: MOCK_WALLET.name }).click();
  await expectCurrentPage(page, "activity");
  await expect(page).toHaveURL(/\/activity$/);
});

test("help for a lost wallet: the command that lets a new owner in", async ({ page }) => {
  await page.goto("/?mock=signin");
  const help = page.getByRole("button", { name: t("auth.signIn.help") });
  await expect(help).toHaveAttribute("aria-expanded", "false");
  await help.click();
  await expect(page.getByText(/reset-owner/)).toBeVisible();
});

test("account: other browsers can be signed out, one or all", async ({ page }) => {
  await page.goto("/settings/account");
  const region = page.getByRole("region", { name: t("settings.account.sessionTitle") });
  await expect(region.getByRole("listitem")).toHaveCount(3);
  await expect(region.getByRole("listitem").first()).toContainText(t("settings.account.thisBrowser"));
  const phone = t("settings.account.browserOn", { browser: "Safari", system: "iOS" });
  await region.getByRole("button", { name: t("settings.account.signOutOf", { name: phone }) }).click();
  await expect(region.getByRole("listitem")).toHaveCount(2);
  await page.reload();
  await region.getByRole("button", { name: t("settings.account.signOutOthers") }).click();
  await expect(region.getByRole("listitem")).toHaveCount(1);
});

test("account: adding a sign-in wallet asks for the master password", async ({ page, consoleGuard }) => {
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
});
