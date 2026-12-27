import type { Locator, Page } from "@playwright/test";
import { openAccountMenu } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The mascot in windows (docs/design/mascot.md): one, in a place of its own in the head, and none at a question about money.

const figure = (window: Locator) => window.locator("[data-mascot]");
/** What the server would push (src/dev/mock.ts). */
const emit = (page: Page, event: object) => page.evaluate((e) => (window as unknown as { __mockEmit: (event: object) => void }).__mockEmit(e), event);
const deposit = (walletId: string) => ({
  type: "deposit",
  deposit: {
    id: `d_${walletId}`,
    chain: "ethereum",
    walletId,
    txHash: "0x1",
    logIndex: 0,
    asset: "native",
    symbol: "ETH",
    decimals: 18,
    amount: "1000000000000000",
    fromAddress: null,
    blockNumber: "1",
    status: "confirmed",
    usdValue: 3,
    simulated: true,
    detectedAt: new Date().toISOString(),
  },
});

test("window figures: an address is pointed at, copying it is nodded at, and a deposit to it is caught", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.receiveAria", { label: "Main deposits" }) }).click();
  const window = page.getByRole("dialog");
  await expect(window).toContainText(t("strategies.deposit.onlyNetwork", { chain: "Ethereum" }));
  await expect(figure(window)).toHaveCount(1);
  await expect(figure(window)).toHaveAttribute("data-mascot", "present");
  // The window grows a little as it opens.
  await window.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const place = await figure(window).boundingBox();

  await window.getByRole("button", { name: t("explorer.copyAddress") }).click();
  await expect(figure(window)).toHaveAttribute("data-mascot", "nod");
  await expect(figure(window)).toHaveAttribute("data-mascot", "present");

  await emit(page, deposit("w_other"));
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: t("live.simulatedDeposit") })).toBeVisible();
  await expect(figure(window)).toHaveAttribute("data-mascot", "present");
  await emit(page, deposit("w_eth1"));
  await expect(figure(window)).toHaveAttribute("data-mascot", "receive");
  expect(await figure(window).boundingBox()).toEqual(place);
  await expect(figure(window)).toHaveAttribute("data-mascot", "present", { timeout: 10_000 });

  // Never beside the code or over it: a camera has to read it.
  const code = await window.getByRole("img", { name: t("strategies.deposit.qr", { chain: "Ethereum" }) }).boundingBox();
  expect(place!.y + place!.height).toBeLessThanOrEqual(code!.y);
});

test("window figures: it asks before something is removed or left, and keeps the warning", async ({ page }) => {
  await page.goto("/settings/integrations");
  await page
    .getByRole("button", { name: /^Revoke/ })
    .first()
    .click();
  const question = page.getByRole("alertdialog");
  await expect(figure(question)).toHaveAttribute("data-mascot", "guest");
  await expect(question).toHaveAttribute("data-confirm-variant", "destructive");
  await question.getByRole("button", { name: t("common.cancel") }).click();

  await page.goto("/settings/deposits");
  await page.getByRole("textbox").first().fill("7");
  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("account.lockVault") }).click();
  await expect(figure(question)).toHaveAttribute("data-mascot", "sleep");
  await question.getByRole("button", { name: t("settings.save.stay") }).click();
  await openAccountMenu(page);
  await page.getByRole("menuitem", { name: t("account.signOut") }).click();
  await expect(figure(question)).toHaveAttribute("data-mascot", "shrug");
});

test("window figures: none where it is about money", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: t("strategies.card.more", { name: "Weekly rotation from ETH and USDC" }) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("strategies.card.close")}`) }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText(t("strategies.close.desc"));
  await expect(figure(question)).toHaveCount(0);
  await question.getByRole("button", { name: t("common.cancel") }).click();

  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") }).click();
  await expect(question).toContainText(t("killSwitch.stopTitle"));
  await expect(figure(question)).toHaveCount(0);
});
