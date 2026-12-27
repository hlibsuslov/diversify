import type { Page } from "@playwright/test";
import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Home's Customize dialog: arranging on a copy that only Done saves, by keyboard, buttons and drag, and a layout saved
// by an older version read without losing anything. The "Status and numbers" block itself is in home-status.spec.ts.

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
  await expect(deposits.getByRole("radio", { name: t("home.customize.wide") })).toBeChecked();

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

test("customize: the overlay follows the pointer across columns and one drag creates one undo step", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto("/");
  const dialog = await openCustomize(page);
  const tile = dialog.locator('[data-tile="deposits"]');
  const original = (await tile.boundingBox())!;
  const grip = (await tile.locator('[data-act="grip"]').boundingBox())!;
  const neighbour = (await dialog.locator('[data-tile="holdings"]').boundingBox())!;
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  const boundary = (original.x + original.width + neighbour.x) / 2;
  const undo = dialog.getByRole("button", { name: t("home.customize.undo") });

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(boundary + 24, y, { steps: 10 });
  await expect(tile).toHaveAttribute("data-drop-slot", "");
  await expect(tile).toHaveAttribute("data-place", "right");
  const overlay = page.locator("[data-drag-overlay]");
  await expect(overlay).toBeVisible();
  const lifted = (await overlay.boundingBox())!;
  expect(lifted.width).toBeCloseTo(original.width, 0);
  expect(lifted.height).toBeCloseTo(original.height, 0);
  expect(lifted.x - original.x).toBeCloseTo(boundary + 24 - x, 0);
  await page.mouse.move(boundary - 3, y);
  await page.mouse.move(boundary + 3, y);
  await expect(tile).toHaveAttribute("data-place", "right");
  await expect(undo).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem("diversify-home-layout"))).toBeNull();

  await page.mouse.up();
  await expect(overlay).toHaveCount(0);
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(undo).toBeDisabled();
  await expect(tile).toHaveAttribute("data-place", "left");
});

test("customize: the block library filters and adds on a 360px screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/");
  const dialog = await openCustomize(page);
  const search = dialog.getByRole("searchbox");
  await dialog.getByRole("button", { name: t("home.customize.available"), exact: true }).click();
  await expect(search).toBeInViewport();
  const gas = dialog.locator('[data-avail="gas"]');
  const watchlist = dialog.locator('[data-avail="watchlist"]');
  expect((await gas.boundingBox())!.y).toBeCloseTo((await watchlist.boundingBox())!.y, 0);
  await search.fill(name("gas"));
  await expect(dialog.locator("[data-avail]")).toHaveCount(1);
  await gas.getByText(name("gas"), { exact: true }).click();
  await expect(dialog.locator('[data-tile="gas"]')).toBeVisible();
  await expect(dialog.locator('[data-avail="gas"]')).toHaveCount(0);
  expect(await dialog.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(360);
});

test("customize: a full-width block can move past compact rows while the canvas scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto("/");
  const dialog = await openCustomize(page);
  const canvas = dialog.locator("[data-customize-pane]");
  const status = canvas.locator('[data-tile="status"]');
  const grip = (await status.locator('[data-act="grip"]').boundingBox())!;
  const edge = (await canvas.boundingBox())!;
  await expect(status.getByRole("radiogroup")).toHaveCount(0);

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height - 4);
  await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
  const overlay = page.locator("[data-drag-overlay]");
  const before = (await overlay.boundingBox())!;
  await expect.poll(() => tileOrder(page)).toEqual(["deposits", "holdings", "strategies", "recent", "network", "status"]);
  expect((await overlay.boundingBox())?.y).toBeCloseTo(before.y, 0);
  await page.mouse.up();
  await expect(overlay).toHaveCount(0);
  await expect(status).toHaveAttribute("data-place", "full");
  expect(await tileOrder(page)).toEqual(["deposits", "holdings", "strategies", "recent", "network", "status"]);
});

test("customize: scrolling during a drag updates the preview and dropping over the footer cancels it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto("/");
  const dialog = await openCustomize(page);
  const canvas = dialog.locator("[data-customize-pane]");
  const status = canvas.locator('[data-tile="status"]');
  const grip = (await status.locator('[data-act="grip"]').boundingBox())!;
  const area = (await canvas.boundingBox())!;

  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 4, area.y + area.height / 2);
  await expect(status).toHaveAttribute("data-drop-slot", "");
  const before = await tileOrder(page);
  await page.mouse.wheel(0, 250);
  await expect.poll(() => canvas.evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
  await expect.poll(() => tileOrder(page)).not.toEqual(before);

  await page.mouse.move(area.x + area.width / 4, area.y + area.height + 15);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: t("home.customize.undo") })).toBeDisabled();
  expect(await tileOrder(page)).toEqual(["status", "deposits", "holdings", "strategies", "recent", "network"]);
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
