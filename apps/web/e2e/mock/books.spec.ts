import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Whether the money adds up: one row on Home when it doesn't or an operation needs the owner, a quiet line by the system log always,
// and one window with whose money it is, how much, and the one thing to do.

test("nothing on Home while the books agree; the system log says so", async ({ page }) => {
  await page.goto("/activity?log=1");
  await expect(page.getByRole("button", { name: `${t("books.title")}: ${t("books.agree")}` })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("definition").first()).toBeVisible();
  await expect(page.getByRole("region", { name: t("books.disagree") })).toHaveCount(0);
});

for (const width of [1280, 360]) {
  test(`books that don't agree at ${width} px: the row, the window, and returning money only once it is known not to have landed`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/?mock=books");
    const row = page.getByRole("region", { name: t("books.disagree") });
    await expect(row).toBeVisible();
    await page.screenshot({ path: info.outputPath("home.png") });
    await row.getByRole("button", { name: t("home.attention.review") }).click();

    const dialog = page.getByRole("dialog", { name: t("books.title") });
    const items = dialog.getByRole("listitem");
    await expect(items.filter({ hasText: t("books.mismatch.orphaned") })).toContainText("4.25 USDC");
    await expect(items.filter({ hasText: t("books.reason.needs_gas") })).toContainText("×2");
    await expect(items.filter({ hasText: t("books.reason.vault_locked") }).getByRole("link")).toHaveAttribute("href", "/wallets/security");
    await expect(items.filter({ hasText: t("books.reason.transfer_needs_owner") }).getByRole("link")).toHaveAttribute("href", "/activity?transfers=1");
    await expect(dialog).toContainText(t("books.unbackedFees"));
    expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    await page.screenshot({ path: info.outputPath("books.png") });

    await items
      .filter({ hasText: t("books.reason.outcome_unknown") })
      .getByRole("button", { name: t("books.action.return_to_pot") })
      .click();
    const confirm = page.getByRole("alertdialog");
    const submit = confirm.getByRole("button", { name: t("books.action.return_to_pot") });
    await expect(submit).toBeDisabled();
    await confirm.getByRole("radio", { name: t("books.settle.sent") }).click();
    await expect(submit).toBeDisabled();
    await confirm.getByRole("radio", { name: t("books.settle.absent") }).click();
    await page.screenshot({ path: info.outputPath("settle.png") });
    await submit.click();
    await expect(confirm).toBeHidden();
    await expect(items.filter({ hasText: t("books.reason.outcome_unknown") })).toHaveCount(0);

    await items
      .filter({ hasText: t("books.mismatch.orphaned") })
      .getByRole("button")
      .click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("books.action.return_to_pot") })
      .click();
    await expect(dialog).toContainText(tPlural("books.stuck", 6));

    const gap = items.filter({ hasText: t("books.reason.deposits_unchecked") });
    await expect(gap).toContainText("25 USDC");
    await expect(gap).toContainText(t("books.blocks", { range: "140452394–140850000" }));
    await page.screenshot({ path: info.outputPath("blocks.png") });
    await gap.getByRole("button", { name: t("books.action.dismiss") }).click();
    await expect(gap).toHaveCount(0);
    await expect(dialog).toContainText(tPlural("books.stuck", 5));
  });
}
