import type { Page } from "@playwright/test";
import { expectCurrentPage, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

test("privacy mode and theme survive a reload", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const html = page.locator("html");
  await expect(html).not.toHaveClass(/\bdark\b/);
  await expect(html).not.toHaveClass(/\bprivacy\b/);

  await page.getByRole("button", { name: t("privacy.hide") }).click();
  await expect(html).toHaveClass(/\bprivacy\b/);
  await goTo(page, "settings");
  await page
    .getByRole("radiogroup", { name: t("theme.title") })
    .getByRole("radio", { name: t("theme.dark") })
    .click();
  await expect(html).toHaveClass(/\bdark\b/);

  await page.reload();
  await expectCurrentPage(page, "settings");
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(html).toHaveClass(/\bprivacy\b/);
  await expect(page.getByRole("button", { name: t("privacy.show") })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radiogroup", { name: t("theme.title") }).getByRole("radio", { name: t("theme.dark") })).toHaveAttribute("aria-checked", "true");
  expect(await stored(page, "diversify-theme")).toBe("dark");
  expect(await stored(page, "diversify-privacy")).toBe("1");
});

test("theme and privacy saved under the old accrue-* keys move over before the first paint", async ({ page }) => {
  await page.addInitScript(() => {
    // Saved by a release from before the rename.
    localStorage.setItem("accrue-theme", "dark");
    localStorage.setItem("accrue-privacy", "1");
    // Every change of <html class>: what it was before, and whether <body> existed yet (it does not while <head> runs).
    const log: { old: string | null; body: boolean }[] = [];
    Object.assign(window, { __e2eClassLog: log });
    new MutationObserver((records) => {
      for (const r of records) if (r.target === document.documentElement) log.push({ old: r.oldValue, body: document.body !== null });
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  });
  await page.goto("/");
  await expectCurrentPage(page, "home");

  const html = page.locator("html");
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(html).toHaveClass(/\bprivacy\b/);
  await expect(page.getByRole("button", { name: t("privacy.show") })).toHaveAttribute("aria-pressed", "true");
  expect(await stored(page, "diversify-theme")).toBe("dark");
  expect(await stored(page, "diversify-privacy")).toBe("1");
  expect(await stored(page, "accrue-theme")).toBeNull();
  expect(await stored(page, "accrue-privacy")).toBeNull();

  // No flash: dark is set while <head> is parsed, before there is a <body> to paint, and never taken off afterwards.
  const log = await page.evaluate(() => (window as unknown as { __e2eClassLog: { old: string | null; body: boolean }[] }).__e2eClassLog);
  expect(log.length).toBeGreaterThan(0);
  expect(log[0]).toEqual({ old: null, body: false });
  for (const change of log.slice(1)) expect(change.old ?? "").toMatch(/\bdark\b/);
});

test("account palettes follow the system and remember each mode separately", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/settings");
  await page.getByRole("link", { name: t("theme.palettes"), exact: true }).click();
  const panel = page.locator("#palettes");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-palette", "cobalt");
  await panel.getByRole("radio", { name: /jade/i }).check();
  await expect(root).toHaveAttribute("data-palette", "jade");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-palette", "cobalt");
  await panel.getByRole("radio", { name: /iris/i }).check();
  await page.reload();
  await expect(panel.getByRole("radio", { name: /iris/i })).toBeChecked();
  await expect(root).toHaveAttribute("data-palette", "iris");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(panel.getByRole("radio", { name: /jade/i })).toBeChecked();
  await expect(root).toHaveAttribute("data-palette", "jade");
});
