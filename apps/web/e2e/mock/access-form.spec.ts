import { expectStillWindow, inviteChatGpt, speak } from "../support/access-form.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

for (const locale of ["en", "uk"] as const) {
  for (const [size, viewport] of [
    ["desktop", { width: 1440, height: 900 }],
    ["360 px", { width: 360, height: 800 }],
  ] as const) {
    test(`access form: switching the level resizes nothing (${locale}, ${size})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await speak(page, locale);
      const dialog = await inviteChatGpt(page, locale);
      await expectStillWindow(dialog, locale);
      await dialog.getByText(t("settings.connect.limits", undefined, locale)).click();
      await expect(dialog.getByLabel(t("settings.keys.name", undefined, locale))).toBeVisible();
      // The opening glides.
      await page.waitForTimeout(400);
      await expectStillWindow(dialog, locale);
    });
  }

  test(`access form: a terminal's approval keeps its size when the password is not asked (${locale})`, async ({ page }) => {
    await speak(page, locale);
    await page.goto("/settings/integrations#connect=KLMN-PQRS");
    await expectStillWindow(page.getByRole("dialog"), locale);
  });
}

test("access form: what lacks in the closed block opens it and takes the focus", async ({ page }) => {
  const dialog = await inviteChatGpt(page);
  const summary = dialog.getByText(t("settings.connect.limits"));
  const name = dialog.getByLabel(t("settings.keys.name"));
  await summary.click();
  await name.fill("");
  await summary.click();
  await expect(name).toBeHidden();
  await dialog.getByRole("button", { name: t("settings.hosted.getCode") }).click();
  await expect(name).toBeFocused();
  await expect(dialog.getByText(t("settings.keys.nameNeeded"))).toBeVisible();

  await name.fill("ChatGPT");
  const until = dialog.getByLabel(t("settings.keys.lastDay"));
  await until.fill("");
  await summary.click();
  await expect(until).toBeHidden();
  await dialog.getByRole("button", { name: t("settings.hosted.getCode") }).click();
  await expect(until).toBeFocused();
  await expect(dialog.getByText(t("settings.keys.lastDayNeeded", { days: "90" }))).toBeVisible();
});

test("access form: the password is shown only on request; a wrong one gets the focus back", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  const dialog = await inviteChatGpt(page);
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  const show = dialog.getByRole("button", { name: t("auth.vault.showPassword") });
  await expect(password).toHaveAttribute("type", "password");
  await expect(show).toHaveAttribute("aria-pressed", "false");
  await password.fill("wrong");
  await show.click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(show).toHaveAttribute("aria-pressed", "true");

  await dialog.getByRole("button", { name: t("settings.hosted.getCode") }).click();
  await expect(password).toHaveAttribute("type", "password");
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await expect(password).toBeFocused();
  expect(await password.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 5]);
  await password.fill("Correct");
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toHaveCount(0);
});

test("access form: what is sent is the key with its bounds and the password, nowhere else", async ({ page }) => {
  const dialog = await inviteChatGpt(page);
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await password.fill("Correct-Horse-Battery-9");
  // The dev mock answers inside the page, so the request is read where it leaves the panel.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      if (String(input).includes("/auth/device/invite"))
        document.body.dataset.sent = String(init?.body).replace(/"password":"Correct-Horse-Battery-9"/, '"password":"(typed)"');
      return send(input, init);
    };
  });
  await dialog.getByRole("button", { name: t("settings.hosted.getCode") }).click();
  await expect(dialog.getByLabel(t("settings.hosted.code"), { exact: true })).toBeVisible();
  const sent = await page.evaluate(() => JSON.parse(document.body.dataset.sent ?? "null"));
  expect(sent).toEqual({
    client: "chatgpt",
    key: { name: "ChatGPT", scope: "full", bounds: { strategies: [], dailyBuyUsd: 100, dailySendUsd: 100, expiresAt: "2027-03-17T23:59:59.999Z" } },
    password: "(typed)",
  });
  const kept = await page.evaluate(() => [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage), document.body.innerHTML].join());
  expect(kept).not.toContain("Correct-Horse-Battery-9");
});
