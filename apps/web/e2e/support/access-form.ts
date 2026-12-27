import type { Locator, Page } from "@playwright/test";
import type { Locale } from "../../src/lib/i18n/core.ts";
import { expect } from "./fixtures.ts";
import { t } from "./i18n.ts";

const LEVELS = ["scopeRead", "scopeControl", "scopeAdmin", "scopeFull"] as const;

export async function speak(page: Page, locale: Locale): Promise<void> {
  await page.addInitScript((l) => localStorage.setItem("diversify-locale", l), locale);
}

export async function inviteChatGpt(page: Page, locale: Locale = "en"): Promise<Locator> {
  await page.goto("/settings/integrations?where=app#connect");
  await page
    .locator("#connect")
    .getByRole("button", { name: t("settings.hosted.getCode", undefined, locale), exact: true })
    .click();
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
  // The four names stand in one row, none scrolled out of it. The names are measured, not the track: its gliding tile can
  // reach past the end for a frame while it moves.
  const rows = await group.getByRole("radio").evaluateAll((all) => all.map((r) => (r as HTMLElement).offsetTop));
  expect(new Set(rows).size).toBe(1);
  const past = await group
    .getByRole("radio")
    .last()
    .evaluate((r: HTMLElement) => r.offsetLeft + r.offsetWidth - (r.parentElement?.clientWidth ?? 0));
  expect(past).toBeLessThanOrEqual(0);
}
