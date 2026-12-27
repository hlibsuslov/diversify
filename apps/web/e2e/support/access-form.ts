import type { Locator, Page } from "@playwright/test";
import type { Locale } from "../../src/lib/i18n/core.ts";
import { expect } from "./fixtures.ts";
import { t } from "./i18n.ts";

const LEVELS = ["scopeRead", "scopeControl", "scopeAdmin", "scopeFull"] as const;

export async function speak(page: Page, locale: Locale): Promise<void> {
  await page.addInitScript((l) => localStorage.setItem("diversify-locale", l), locale);
}

export async function inviteChatGpt(page: Page): Promise<Locator> {
  await page.goto("/settings/integrations#hosted");
  await page.locator("#hosted").getByRole("button", { name: "ChatGPT" }).click();
  return page.getByRole("dialog");
}

/** Every level leaves the window's content as tall as it was, and the switch where it was under the pointer. */
export async function expectStillWindow(dialog: Locator, locale: Locale): Promise<void> {
  const group = dialog.getByRole("radiogroup", { name: t("settings.keys.access", undefined, locale) });
  const seen: string[] = [];
  for (const level of LEVELS) {
    const radio = group.getByRole("radio", { name: t(`settings.keys.${level}`, undefined, locale) });
    await radio.click();
    await expect(radio).toHaveAttribute("aria-checked", "true");
    const height = await dialog.evaluate((d) => d.scrollHeight);
    const top = await group.evaluate((g) => Math.round(g.getBoundingClientRect().top));
    seen.push(`${height}/${top}`);
  }
  expect(new Set(seen).size, `height/switch per level: ${seen.join(", ")}`).toBe(1);
  // The four names stand in one row, none scrolled out of it.
  expect(await group.evaluate((g) => g.scrollWidth - g.clientWidth)).toBeLessThanOrEqual(0);
}
