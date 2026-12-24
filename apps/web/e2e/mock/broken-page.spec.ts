import { expectCurrentPage, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("a page whose file can't be loaded says so in its place; the tabs and the other pages still work", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/wallets-page|dynamically imported module|ERR_FAILED/);
  await page.goto("/");
  await expectCurrentPage(page, "home");
  await page.route("**/features/wallets/wallets-page.tsx*", (route) => route.abort());
  await page
    .getByRole("link", { name: t("nav.wallets") })
    .first()
    .click();
  const failure = page
    .getByRole("main")
    .getByRole("alert")
    .filter({ hasText: t("common.couldNotLoad") });
  await expect(failure.getByRole("button", { name: t("common.tryAgain") })).toBeVisible();
  await goTo(page, "strategies");
  await expect(failure).toHaveCount(0);
});
