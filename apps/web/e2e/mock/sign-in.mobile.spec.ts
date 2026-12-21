import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("phone without a wallet: sign-in points to the wallet apps, not to an extension", async ({ page }) => {
  await page.goto("/?mock=signin");
  await expect(page.getByText(t("auth.picker.phoneTitle"))).toBeVisible();
  // The dev server is plain http: no deep link opens that, so the address is offered to paste.
  await expect(page.getByRole("button", { name: t("auth.picker.copyPanelAddress") })).toBeVisible();
  await expect(page.getByText(t("auth.picker.getMetaMask"))).toHaveCount(0);
});

for (const [name, url] of [
  ["setup code", "/?mock=setup,vault-new,noseed"],
  ["sign-in", "/?mock=signin"],
  ["unlock", "/?mock=vault-locked"],
  ["password", "/?mock=vault-new,noseed"],
  ["recovery phrase", "/?mock=noseed"],
] as const)
  test(`phone: ${name} fits the screen and every button is at least 44 px high`, async ({ page }) => {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const button of await page.locator("button:visible:not([role=checkbox])").all())
      expect(Math.round((await button.boundingBox())!.height), await button.innerText()).toBeGreaterThanOrEqual(44);
  });
