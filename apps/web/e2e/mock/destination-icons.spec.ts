import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's Ethereum address book: "Exchange deposit" starts without an icon, "Cold storage (Ledger)" has a snowflake.
const ENTRY = "Exchange deposit";
// A real 1×1 PNG: the picker decodes it, cuts and re-encodes it at 64×64 in the browser.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

const row = (page: Page) => page.getByRole("listitem").filter({ hasText: ENTRY });
const avatarOf = (scope: Locator) => scope.locator("[data-slot=destination-avatar]").first();

async function openPicker(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: t("wallets.destIcon.change", { label: ENTRY }), exact: true }).click();
  const picker = page.getByRole("dialog", { name: t("wallets.destIcon.label") });
  await expect(picker).toBeVisible();
  return picker;
}

async function save(picker: Locator) {
  await picker.getByRole("button", { name: t("wallets.destIcon.save"), exact: true }).click();
  await expect(picker).toBeHidden();
}

test("destination icons: a glyph and tone, a picture, and back to the monogram", async ({ page }) => {
  await page.goto("/wallets/destinations");
  await expect(avatarOf(row(page))).toHaveAttribute("data-icon-kind", "monogram");
  await expect(avatarOf(row(page))).toHaveText("E");

  await test.step("pick a symbol and a colour; arrows move between the choices", async () => {
    const picker = await openPicker(page);
    const save = picker.getByRole("button", { name: t("wallets.destIcon.save"), exact: true });
    await expect(save).toBeDisabled();
    const glyphs = picker.getByRole("radiogroup", { name: t("wallets.destIcon.glyphs") });
    await glyphs.getByRole("radio", { name: t("wallets.destIcon.glyph.building") }).click();
    await page.keyboard.press("ArrowLeft");
    await expect(glyphs.getByRole("radio", { name: t("wallets.destIcon.glyph.landmark") })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(glyphs.getByRole("radio", { name: t("wallets.destIcon.glyph.landmark") })).toHaveAttribute("aria-checked", "true");
    await picker
      .getByRole("radiogroup", { name: t("wallets.destIcon.tones") })
      .getByRole("radio", { name: t("wallets.destIcon.tone.amber") })
      .click();
    await expect(picker.getByRole("img", { name: ENTRY }).locator("span").first()).toHaveClass(/bg-tone-amber-soft/);
    await save.click();
    await expect(picker).toBeHidden();
    await expect(page.getByText(t("wallets.destIcon.saved"))).toBeVisible();
    await expect(avatarOf(row(page))).toHaveAttribute("data-icon-kind", "glyph");
  });

  await test.step("the Send recipient picker shows it after navigating", async () => {
    await page
      .getByRole("link", { name: t("nav.wallets") })
      .first()
      .click();
    await page.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }), exact: true }).click();
    const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }) });
    await expect(dialog.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
    await dialog.getByRole("radio", { name: t("wallets.transfer.modeAll"), exact: true }).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.next"), exact: true }).click();
    const saved = dialog.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio");
    const mark = avatarOf(saved.filter({ hasText: ENTRY }));
    await expect(mark).toHaveAttribute("data-icon-kind", "glyph");
    await expect(mark.locator("span").first()).toHaveClass(/bg-tone-amber-soft/);
    await expect(avatarOf(saved.filter({ hasText: "Cold storage (Ledger)" }))).toHaveAttribute("data-icon-kind", "glyph");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("upload a picture", async () => {
    await page.locator(`a[href="/wallets/destinations"]`).first().click();
    const picker = await openPicker(page);
    await picker.getByTestId("destination-icon-file").setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: PNG });
    await expect(picker.locator("img")).toHaveAttribute("src", /^data:image\/(webp|png|jpeg);base64,/);
    await save(picker);
    await expect(avatarOf(row(page))).toHaveAttribute("data-icon-kind", "image");
    await expect(avatarOf(row(page)).locator("img")).toHaveAttribute("alt", ENTRY);
  });

  await test.step("a file that is not a picture is refused in place", async () => {
    const picker = await openPicker(page);
    await picker.getByTestId("destination-icon-file").setInputFiles({ name: "icon.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
    await expect(picker.getByRole("alert")).toHaveText(t("wallets.destIcon.error.type"));
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
  });

  await test.step("remove it: the first letter again", async () => {
    const picker = await openPicker(page);
    await picker.getByRole("button", { name: t("wallets.destIcon.remove") }).click();
    await save(picker);
    await expect(avatarOf(row(page))).toHaveAttribute("data-icon-kind", "monogram");
    await expect(avatarOf(row(page))).toHaveText("E");
  });
});
