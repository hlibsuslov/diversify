import type { Page } from "@playwright/test";
import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Home's "Status and numbers" block and the Customize dialog: arranging on a copy that only Done saves, by keyboard,
// buttons and drag, and a layout saved by an older version read without losing anything.

const name = (id: string) => t(`home.widget.${id}.name` as Parameters<typeof t>[0]);
const homeBlocks = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 });
const tiles = (page: Page) => page.getByRole("dialog").locator("[data-tile]");
const tileOrder = (page: Page) => tiles(page).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.tile));
const announcement = (page: Page) => page.getByRole("dialog").getByRole("status");

async function openCustomize(page: Page) {
  await page.getByRole("button", { name: t("home.customize.button") }).click();
  const dialog = page.getByRole("dialog", { name: t("home.customize.title") });
  await expect(dialog).toBeVisible();
  // Let the opening animation finish, so positions measured for a drag are final.
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  return dialog;
}

test("status and numbers: what runs now apart from the 30-day figures", async ({ page }) => {
  await page.goto("/");
  const period = page.getByRole("definition").first();
  await expect(period).toBeVisible();
  const figures = page
    .getByRole("main")
    .locator("dl")
    .filter({ has: page.getByText(t("home.stats.volume"), { exact: true }) });
  await expect(figures.getByText(t("home.stats.success"), { exact: true })).toBeVisible();
  await expect(figures.getByText(t("home.stats.fee"), { exact: true })).toBeVisible();
  await expect(figures.getByText(t("home.stats.deposits"), { exact: true })).toBeVisible();
  // The active-strategies count belongs to "now", not to the period.
  await expect(figures.getByText(t("home.stats.active"), { exact: true })).toHaveCount(0);
  await expect(page.getByRole("main").getByText(t("home.stats.active"), { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByText(t("home.stats.now"), { exact: true })).toBeVisible();
});

test("status and numbers with nothing bought: no rate, no average, no NaN", async ({ page }) => {
  await page.goto("/?mock=empty");
  const main = page.getByRole("main");
  const figures = main.locator("dl").filter({ has: page.getByText(t("home.stats.volume"), { exact: true }) });
  await expect(figures).toBeVisible();
  await expect(figures).not.toContainText("NaN");
  await expect(figures.getByText(t("home.stats.noBuys"))).toBeVisible();
  await expect(figures.getByText(t("home.stats.noTries"))).toBeVisible();
  await expect(figures.getByText(t("home.stats.noFee"))).toBeVisible();
  await expect(figures.getByText(tPlural("home.stats.depositsHint", 0))).toBeVisible();
});

test("customize: reorder by keyboard, resize, hide and bring back; Done saves and it stays after navigation", async ({ page }) => {
  await page.goto("/");
  await expect(homeBlocks(page).nth(1)).toHaveText(name("deposits"));
  const dialog = await openCustomize(page);
  expect(await tileOrder(page)).toEqual(["status", "deposits", "holdings", "strategies", "recent", "network"]);

  // The grip moves a block with the arrow keys; Home takes it to the start.
  const grip = dialog.getByRole("button", { name: t("home.customize.grip", { name: name("recent") }), exact: true });
  await grip.focus();
  await page.keyboard.press("ArrowUp");
  await expect(announcement(page)).toHaveText(t("home.customize.movedTo", { name: name("recent"), position: 4, total: 6, place: t("home.customize.left") }));
  await page.keyboard.press("Home");
  await expect(grip).toBeFocused();
  expect(await tileOrder(page)).toEqual(["recent", "status", "deposits", "holdings", "strategies", "network"]);

  // Wide takes the full row.
  const deposits = dialog.locator('[data-tile="deposits"]');
  await deposits.getByRole("radio", { name: t("home.customize.wide") }).click();
  await expect(deposits).toHaveAttribute("data-place", "full");

  // Hidden blocks wait in the catalog and come back once.
  await dialog.getByRole("button", { name: t("home.customize.hide", { name: name("holdings") }) }).click();
  await expect(dialog.locator('[data-tile="holdings"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: t("home.customize.add", { name: name("holdings") }) }).click();
  await expect(dialog.locator('[data-tile="holdings"]')).toHaveCount(1);
  await expect(dialog.getByRole("button", { name: t("home.customize.add", { name: name("holdings") }) })).toHaveCount(0);

  // Undo takes the last step back.
  await dialog.getByRole("button", { name: t("home.customize.undo") }).click();
  await expect(dialog.locator('[data-tile="holdings"]')).toHaveCount(0);

  await dialog.getByRole("button", { name: t("home.customize.done") }).click();
  await expect(dialog).toBeHidden();
  await expect(homeBlocks(page)).toHaveText([name("recent"), name("status"), name("deposits"), name("strategies")]);

  await goTo(page, "strategies");
  await goTo(page, "home");
  await expect(homeBlocks(page)).toHaveText([name("recent"), name("status"), name("deposits"), name("strategies")]);

  // Reset brings the default back, and Done saves it.
  const again = await openCustomize(page);
  await again.getByRole("button", { name: t("home.customize.reset") }).click();
  expect(await tileOrder(page)).toEqual(["status", "deposits", "holdings", "strategies", "recent", "network"]);
  await again.getByRole("button", { name: t("home.customize.done") }).click();
  await expect(homeBlocks(page).first()).toHaveText(name("status"));
});

test("customize: closing with changes asks; discarding leaves Home as it was", async ({ page }) => {
  await page.goto("/");
  const dialog = await openCustomize(page);
  await dialog.getByRole("button", { name: t("home.customize.hide", { name: name("deposits") }) }).click();
  await page.keyboard.press("Escape");
  const ask = page.getByRole("alertdialog", { name: t("home.customize.unsavedTitle") });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: t("home.customize.keepEditing") }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-tile="deposits"]')).toHaveCount(0);

  await dialog.getByRole("button", { name: t("common.close") }).click();
  await ask.getByRole("button", { name: t("home.customize.discard") }).click();
  await expect(dialog).toBeHidden();
  await expect(homeBlocks(page).nth(1)).toHaveText(name("deposits"));
  expect(await page.evaluate(() => localStorage.getItem("diversify-home-layout"))).toBeNull();
});

test("customize: a tile dragged by its grip moves, and Escape during the drag puts it back", async ({ page }) => {
  // Tall enough for both tiles to be in view without scrolling the dialog.
  await page.setViewportSize({ width: 1280, height: 1300 });
  await page.goto("/");
  const dialog = await openCustomize(page);
  const grip = dialog.locator('[data-tile="recent"] [data-act="grip"]');
  const target = dialog.locator('[data-tile="deposits"]');
  const from = await grip.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("tiles not laid out");

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8);
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2);
  expect(await tileOrder(page)).toEqual(["status", "recent", "deposits", "holdings", "strategies", "network"]);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  expect(await tileOrder(page)).toEqual(["status", "deposits", "holdings", "strategies", "recent", "network"]);
  await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 8, from.y + from.height / 2 + 8);
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2);
  await page.mouse.up();
  expect(await tileOrder(page)).toEqual(["status", "recent", "deposits", "holdings", "strategies", "network"]);
  await expect(dialog.getByRole("button", { name: t("home.customize.undo") })).toBeEnabled();
});

test("customize: a layout saved by an older version keeps its blocks, order and sizes; hidden ones stay hidden", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() =>
    localStorage.setItem(
      "diversify-home-layout",
      JSON.stringify({
        v: 1,
        items: [
          { id: "recent", size: "wide" },
          { id: "status", size: "wide" },
          { id: "retired-block", size: "wide" },
          { id: "holdings", size: "compact" },
        ],
      }),
    ),
  );
  await page.reload();
  await expect(homeBlocks(page)).toHaveText([name("recent"), name("status"), name("holdings")]);

  const dialog = await openCustomize(page);
  expect(await tileOrder(page)).toEqual(["recent", "status", "holdings"]);
  await expect(dialog.locator('[data-tile="recent"]').getByRole("radio", { name: t("home.customize.wide") })).toBeChecked();
  await expect(dialog.getByRole("button", { name: t("home.customize.add", { name: name("deposits") }) })).toBeVisible();
});

test("customize: damaged saved text gives the default Home without an error", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("diversify-home-layout", "{not json"));
  await page.reload();
  await expect(homeBlocks(page).first()).toHaveText(name("status"));
  await expect(homeBlocks(page).nth(1)).toHaveText(name("deposits"));
});
