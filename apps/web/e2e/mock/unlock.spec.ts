import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("unlock: a wrong password is refused, the right one opens Home", async ({ page }) => {
  await page.goto("/?mock=vault-locked");
  await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeVisible();
  const password = page.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  const unlock = page.getByRole("button", { name: t("auth.vault.unlock"), exact: true });

  // The dev mock refuses the password "wrong" and takes anything else.
  await password.fill("wrong");
  await unlock.click();
  await expect(page.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await expect(password).toHaveAttribute("aria-invalid", "true");

  await password.fill("Correct-Horse-Battery-9");
  await unlock.click();
  await expectCurrentPage(page, "home");
  await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeHidden();
});
