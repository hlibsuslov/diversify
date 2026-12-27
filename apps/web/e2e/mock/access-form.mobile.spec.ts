import { expectStillWindow, inviteChatGpt, speak } from "../support/access-form.ts";
import { test } from "../support/fixtures.ts";

// Runs in the "mobile" project: a touch screen, where the targets are taller.
for (const locale of ["en", "uk"] as const) {
  test(`access form on a phone: switching the level resizes nothing (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await speak(page, locale);
    await expectStillWindow(await inviteChatGpt(page, locale), locale);
  });
}
