import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const USDC = { chain: "ethereum", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" };

async function openWatchlist(page: Page) {
  const widget = page.getByRole("region", { name: t("home.widget.watchlist.name"), exact: true });
  await widget.getByRole("button", { name: new RegExp(`^(?:${t("home.watch.add")}|${t("home.watch.edit")})$`) }).click();
  return page.getByRole("dialog", { name: t("home.watch.editTitle") });
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("diversify-home-layout", JSON.stringify({ v: 1, items: [{ id: "watchlist", size: "wide" }] }));
  });
});

test("search across networks by token name or ticker and add from the keyboard", async ({ page }) => {
  await page.goto("/");
  const dialog = await openWatchlist(page);
  const search = dialog.getByRole("combobox", { name: t("home.watch.search") });
  await expect(search).toBeFocused();
  await search.fill("Jupiter");
  const jup = dialog.getByRole("option", { name: /JUP.*Jupiter/ });
  await expect(jup).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  const following = dialog.getByRole("list", { name: t("home.watch.following") });
  await expect(following.getByRole("button", { name: t("home.watch.remove", { symbol: "JUP" }) })).toBeVisible();
  await expect(jup).toHaveAttribute("aria-disabled", "true");

  await dialog.getByRole("button", { name: t("home.watch.done") }).click();
  // The mock answers in the page itself, so a reload would cut the call short: wait until its "server" has the token.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("mock-server-watchlist"))).toContain("JUP");
  await page.reload();
  const reopened = await openWatchlist(page);
  await expect(reopened.getByRole("button", { name: t("home.watch.remove", { symbol: "JUP" }) })).toBeVisible();
});

test("on a phone two listings of the same ticker remain distinguishable and a saved entry can be removed", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript((token) => {
    localStorage.setItem("diversify-home-watchlist", JSON.stringify({ v: 1, tokens: [token] }));
  }, USDC);
  await page.goto("/");
  const dialog = await openWatchlist(page);
  const following = dialog.getByRole("list", { name: t("home.watch.following") });
  // The list this browser kept moved to the server, and is not kept here any more.
  await expect(following.getByRole("listitem")).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem("diversify-home-watchlist"))).toBeNull();
  const search = dialog.getByRole("combobox", { name: t("home.watch.search") });
  await search.fill("USDC");
  const eth = dialog.getByRole("option", { name: /^USDC.*Ethereum/ });
  const sol = dialog.getByRole("option", { name: /^USDC.*Solana/ });
  await expect(eth).toHaveAttribute("aria-disabled", "true");
  await sol.click();
  await expect(following.getByRole("listitem")).toHaveCount(2);
  await expect(following.getByText("Ethereum", { exact: true })).toBeVisible();
  await expect(following.getByText("Solana", { exact: true })).toBeVisible();
  await following.getByRole("button", { name: /Stop following USDC.*Ethereum/ }).click();
  await expect(following.getByRole("listitem")).toHaveCount(1);
  await expect(eth).toHaveAttribute("aria-disabled", "false");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});
