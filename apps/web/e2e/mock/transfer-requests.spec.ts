import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("transfer requests: what an agent asked for waits on Wallets until the owner approves (with a confirmation) or rejects it", async ({ page }) => {
  await page.goto("/wallets");
  const section = page.getByRole("region", { name: t("wallets.transferRequests.title") });
  await expect(section.getByRole("button", { name: t("wallets.transferRequests.approve") })).toHaveCount(2);

  await test.step("approving asks first, then the request leaves the list", async () => {
    await section
      .getByRole("button", { name: t("wallets.transferRequests.approve") })
      .first()
      .click();
    const dialog = page.getByRole("alertdialog", { name: t("wallets.transferRequests.confirmTitle") });
    await dialog.getByRole("button", { name: t("wallets.transferRequests.approve") }).click();
    await expect(page.getByText(t("wallets.transferRequests.approved"))).toBeVisible();
    await expect(section.getByRole("button", { name: t("wallets.transferRequests.approve") })).toHaveCount(1);
  });

  await test.step("rejecting needs no confirmation, and with nothing left the section goes away", async () => {
    await section.getByRole("button", { name: t("wallets.transferRequests.reject") }).click();
    await expect(page.getByRole("region", { name: t("wallets.transferRequests.title") })).toHaveCount(0);
  });
});
