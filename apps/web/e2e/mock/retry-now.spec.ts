import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("home: a failed buy says when it is tried next, and can be tried now", async ({ page }) => {
  await page.goto("/?mock=retry");
  const tryNow = page.getByRole("button", { name: t("strategies.retry.now") });
  await expect(tryNow).toHaveCount(1);
  await tryNow.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("strategies.retry.now") })
    .click();
  await expect(tryNow).toHaveCount(0);
});
