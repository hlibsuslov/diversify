import { expectCurrentPage, goTo, mainNav } from "../support/app.ts";
import { t } from "../support/i18n.ts";
import { finishFirstRun } from "../support/setup.ts";
import { installWallet } from "../support/wallet.ts";
import { expect, test } from "./fixtures.ts";
import { OWNER } from "./wallets.ts";

// What an open tab lives through while the server or its files change under it. On the built panel: the dev server names no files by hash.
test("an open tab outlives a failed check, an absent server and an upgrade", async ({ page, realServer, consoleGuard }) => {
  test.slow();
  await page.clock.install();
  await installWallet(page, OWNER);
  await page.goto("/");
  await page.getByRole("textbox", { name: t("auth.signIn.setupCode") }).fill(realServer.setupCode);
  await page.getByRole("button", { name: t("common.continue") }).click();
  await page.getByRole("button", { name: OWNER.name }).click();
  await finishFirstRun(page, "Correct-Horse-Battery-9");
  consoleGuard.allow(/status of (404|502)|ERR_FAILED|dynamically imported module/);

  const mark = () => page.evaluate(() => Object.assign(window, { sameTab: true }));
  const marked = () => page.evaluate(() => "sameTab" in window);

  await test.step("a session and a vault that can't be checked keep the page", async () => {
    let refused = 0;
    for (const path of ["**/api/auth/session", "**/api/vault"])
      await page.route(path, (route) => {
        refused++;
        return route.fulfill({ status: 502, body: "bad gateway" });
      });
    await page.clock.fastForward(61_000);
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => refused).toBeGreaterThan(1);
    await page.clock.fastForward(10_000); // the vault's retries
    await expect(mainNav(page)).toBeVisible();
    await expect(page.getByText(t("app.cannotReach"))).toHaveCount(0);
    await expect(page.getByText(t("auth.vault.cannotReach"))).toHaveCount(0);
    await page.unrouteAll();
  });

  await test.step("a page's file with the server away: said in its place, not reloaded", async () => {
    await mark();
    await page.route(/\/assets\/help-page|\/api\/health/, (route) => route.abort());
    await page.evaluate(() => {
      window.history.pushState(null, "", "/help");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(
      page
        .getByRole("main")
        .getByRole("alert")
        .filter({ hasText: t("common.couldNotLoad") }),
    ).toBeVisible();
    expect(await marked()).toBe(true);
    await page.unrouteAll();
  });

  await test.step("a page's file that an upgrade took away: the tab reloads itself, once, and shows the page", async () => {
    await page.route("**/assets/activity-page*", (route) => route.fulfill({ status: 404, body: "{}" }), { times: 1 });
    await goTo(page, "activity");
    await expect(page.getByRole("heading", { level: 1, name: t("nav.activity") })).toBeVisible();
    await expectCurrentPage(page, "activity");
    expect(await marked()).toBe(false);
  });
});
