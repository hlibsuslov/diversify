import { expectCurrentPage, goTo, type PageName } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("?mock=empty: every page explains that there is nothing yet", async ({ page }) => {
  await page.goto("/?mock=empty");
  await expectCurrentPage(page, "home");
  const main = page.getByRole("main");
  await expect(main.getByText(t("home.brief.none"))).toBeVisible();
  await expect(main.getByText(t("home.addresses.none"))).toBeVisible();
  await expect(main.getByText(t("home.summary.nothingBought"))).toBeVisible();
  await expect(main.getByText(t("home.summary.holdingsEmpty"))).toBeVisible();
  await expect(main.getByText(t("home.recent.none"))).toBeVisible();

  await goTo(page, "strategies");
  await expect(main.getByText(t("home.brief.none"))).toBeVisible();
  await expect(main.getByText(t("strategies.list.emptyDesc"))).toBeVisible();
  // One primary per screen: the empty state's New strategy, none in the head row.
  await expect(main.getByRole("button", { name: t("home.brief.newStrategy") })).toHaveCount(1);

  await goTo(page, "wallets");
  await expect(main.getByText(t("wallets.receive.noStrategy", { chain: "Ethereum" }))).toBeVisible();

  await goTo(page, "activity");
  await expect(main.getByText(t("activity.noActivity"))).toBeVisible();
});

// Every API call but sign-in and the vault answers 500. Failed loads are retried twice first, so the error takes a few
// seconds to show; each page is its own test so they wait in parallel.
const PAGES: [PageName, string][] = [
  ["home", "/"],
  ["strategies", "/strategies"],
  ["wallets", "/wallets"],
  ["activity", "/activity"],
  ["settings", "/settings"],
];
for (const [name, path] of PAGES) {
  test(`?mock=error: ${name} says the data could not load and offers a retry`, async ({ page }) => {
    await page.goto(`${path}?mock=error`);
    await expectCurrentPage(page, name);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const failure = page
      .getByRole("main")
      .getByRole("alert")
      .filter({ hasText: t("common.couldNotLoad") })
      .first();
    await expect(failure).toBeVisible({ timeout: 15_000 });
    await expect(failure.getByRole("button", { name: t("common.tryAgain") })).toBeVisible();
  });
}
