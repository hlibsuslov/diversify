/** The new-strategy steps: progress on the rail, Back and Next in the footer, Review before Create, and the jump to an error. */
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const next = (section: string) => t("strategies.form.next", { section });

/** "Step n of 6": over the title on a desktop, over the step select on a phone. */
const position = (dialog: Locator, step: number) =>
  dialog.getByText(t("strategies.wizard.stepOf", { step, total: 6 }), { exact: true }).filter({ visible: true });

async function openNew(page: Page): Promise<Locator> {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  return page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
}

test("a new strategy walks numbered steps, reads them back on Review and is created from there", async ({ page }) => {
  const dialog = await openNew(page);
  const rail = dialog.getByRole("navigation", { name: t("strategies.form.sections") });

  await test.step("step 1: the name, with Close instead of Back and no Create yet", async () => {
    await expect(position(dialog, 1)).toBeVisible();
    await expect(rail.getByRole("button", { name: t("strategies.wizard.name"), exact: true })).toHaveAttribute("aria-current", "true");
    await expect(dialog.getByRole("button", { name: t("strategies.wizard.back") })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: t("strategies.dialog.create") })).toHaveCount(0);
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E wizard");
  });

  await test.step("Next and Back move one step and focus it", async () => {
    await dialog.getByRole("button", { name: next(t("strategies.source.title")) }).click();
    await expect(position(dialog, 2)).toBeVisible();
    await expect(dialog.getByRole("region", { name: t("strategies.source.title") }).first()).toBeFocused();
    await dialog.getByRole("button", { name: t("strategies.wizard.back") }).click();
    await expect(position(dialog, 1)).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: t("strategies.advanced.name") })).toHaveValue("E2E wizard");
    await dialog.getByRole("button", { name: next(t("strategies.source.title")) }).click();
  });

  await test.step("steps 3 to 5", async () => {
    await dialog.getByRole("button", { name: next(t("strategies.allocation.title")) }).click();
    await expect(position(dialog, 3)).toBeVisible();
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: /^Blue chips/ }).click();
    await dialog.getByRole("button", { name: next(t("strategies.timing.label")) }).click();
    await expect(position(dialog, 4)).toBeVisible();
    await dialog.getByRole("button", { name: next(t("strategies.destination.title")) }).click();
    await expect(position(dialog, 5)).toBeVisible();
    await dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") }).click();
    await page.getByRole("option", { name: /^Cold storage \(Ledger\)/ }).click();
    // The steps already seen are marked done on the rail.
    await expect(rail.getByRole("button", { name: `${t("strategies.allocation.title")}, ${t("strategies.form.edited")}` }).locator("svg")).toHaveCount(1);
  });

  await test.step("Review reads every choice back, then Create saves", async () => {
    await dialog.getByRole("button", { name: next(t("strategies.wizard.review")) }).click();
    await expect(position(dialog, 6)).toBeVisible();
    const review = dialog.getByRole("list", { name: t("strategies.wizard.review") });
    await expect(review).toContainText("E2E wizard");
    await expect(review).toContainText("Blue chips");
    await expect(review).toContainText("Cold storage (Ledger)");
    await expect(review).toContainText(t("strategies.wizard.defaults"));
    await expect(review.getByRole("button", { name: /^Fix/ })).toHaveCount(0);
    await expect(dialog.getByText(t("strategies.wizard.startsPaused"))).toBeVisible();
    await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    const saved = page.getByRole("dialog", { name: "E2E wizard" });
    await expect(saved).toBeVisible();
    // Saved, its settings open as any saved strategy's: on Deposits, with no steps and no Review.
    await saved.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    const sections = saved.getByRole("navigation", { name: t("strategies.form.sections") });
    await expect(sections.getByRole("button", { name: t("strategies.source.title"), exact: true })).toHaveAttribute("aria-current", "true");
    await expect(sections.getByRole("button", { name: t("strategies.wizard.review") })).toHaveCount(0);
  });
});

test("Review marks the steps with an error, and Fix opens the step and focuses its field", async ({ page }) => {
  const dialog = await openNew(page);
  const rail = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  await rail.getByRole("button", { name: t("strategies.wizard.review"), exact: true }).click();

  const review = dialog.getByRole("list", { name: t("strategies.wizard.review") });
  await expect(review).toContainText(t("strategies.errors.basket"));
  await expect(rail.getByRole("button", { name: `${t("strategies.allocation.title")}, ${t("strategies.form.hasError")}` })).toBeVisible();

  await review.getByRole("button", { name: t("strategies.wizard.fixStep", { step: t("strategies.allocation.title") }) }).click();
  await expect(position(dialog, 3)).toBeVisible();
  const basket = dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) });
  await expect(basket).toHaveAttribute("aria-invalid", "true");

  // Create from Review with an error left opens the first step that holds one and focuses its field.
  await basket.click();
  await page.getByRole("option", { name: /^Blue chips/ }).click();
  await rail.getByRole("button", { name: t("strategies.wizard.review"), exact: true }).click();
  await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
  const picker = dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") });
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText(t("strategies.dialog.created"))).toBeHidden();
});

test("a double click on Next: Review stops on Review and creates nothing", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog
    .getByRole("navigation", { name: t("strategies.form.sections") })
    .locator('button[value="destination"]')
    .click();
  await dialog.getByRole("button", { name: next(t("strategies.wizard.review")) }).dblclick();
  await expect(position(dialog, 6)).toBeVisible();
  await expect(dialog.getByRole("list", { name: t("strategies.wizard.review") })).toContainText(t("strategies.errors.basket"));
  await expect(page.getByText(t("strategies.dialog.created"))).toBeHidden();
});

test("discarding the draft on Review keeps the errors of the empty form in sight", async ({ page }) => {
  const dialog = await openNew(page);
  await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E discard");
  await dialog
    .getByRole("navigation", { name: t("strategies.form.sections") })
    .locator('button[value="review"]')
    .click();
  await dialog.getByRole("button", { name: t("drafts.discard"), exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("drafts.discard") })
    .click();
  const review = dialog.getByRole("list", { name: t("strategies.wizard.review") });
  await expect(review).not.toContainText("E2E discard");
  await expect(review).toContainText(t("strategies.errors.basket"));
});
