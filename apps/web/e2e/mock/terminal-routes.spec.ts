import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("account: the terminal's lines follow where it is, and a local one has no way to choose", async ({ page }) => {
  await page.goto("/settings/account");
  const region = page.getByRole("region", { name: t("settings.terminal.title") });
  const login = region.getByRole("group", { name: t("settings.terminal.step1") });
  const via = region.getByRole("group", { name: t("settings.guide.via") });
  const server = region.getByRole("radio", { name: t("settings.guide.place.server") });

  await region.getByRole("radio", { name: "HTTPS" }).click();
  await expect(login).toContainText("diversify login --url https://");

  await region.getByRole("radio", { name: "SSH" }).click();
  await expect(region.getByText(t("settings.guide.needSsh"))).toBeVisible();
  await region.getByLabel(t("settings.guide.ssh")).fill("me@server");
  await expect(login).toContainText("ssh -t me@server");

  await server.click();
  await expect(via).toHaveCount(0);
  await expect(region.getByText(t("settings.terminal.local"))).toBeVisible();
  await expect(login).not.toContainText("ssh ");
  await expect(login).toContainText("login");
});
