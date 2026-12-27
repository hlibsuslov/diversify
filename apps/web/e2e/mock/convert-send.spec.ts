import type { Locator, Page } from "@playwright/test";
import { pickerOption } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Convert and send, on the dev mock's data: "Main deposits" (Ethereum) holds 1850.4 USDC, 412.6 LINK and 1.284 ETH that no pot
// claims; "Cold storage (Ledger)" is in the address book, "Spare address" is another wallet with its key here.

async function openConvert(page: Page, label = "Main deposits") {
  await page.goto("/wallets");
  const actions = page.getByRole("button", { name: t("wallets.card.actions", { label }) });
  await expect(actions).toBeVisible();
  await actions.click();
  await page.getByRole("menuitem", { name: t("convert.menu") }).click();
  const dialog = page.getByRole("dialog", { name: t("convert.title", { label }) });
  // What can be converted loads when the dialog opens.
  await expect(dialog.getByRole("checkbox").first()).toBeVisible();
  return dialog;
}

const tick = (dialog: Locator, symbol: string) => dialog.getByRole("checkbox", { name: t("convert.select", { symbol }) });

async function pickTarget(page: Page, dialog: Locator, symbol: string) {
  await dialog.getByRole("combobox").click();
  const picker = page.getByRole("dialog", { name: t("convert.pickAsset") });
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill(symbol);
  await pickerOption(picker, symbol).click();
  await expect(picker).toBeHidden();
  await expect(dialog.getByRole("combobox")).toContainText(symbol);
}

const recipient = (dialog: Locator, name: RegExp) => dialog.getByRole("radiogroup", { name: t("convert.to") }).getByRole("radio", { name });

test("convert and send: balances are chosen one by one, reviewed with their costs, then followed to the end", async ({ page }) => {
  const dialog = await openConvert(page);

  await test.step("nothing is selected for the owner, and nothing can go on without an asset and a recipient", async () => {
    for (const symbol of ["ETH", "LINK", "USDC"]) await expect(tick(dialog, symbol)).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: t("convert.preview") })).toBeDisabled();
    await tick(dialog, "USDC").click();
    await expect(dialog.getByRole("textbox", { name: t("convert.amount", { symbol: "USDC" }) })).toHaveAttribute("placeholder", t("convert.maxPlaceholder"));
    await expect(dialog.getByRole("button", { name: t("convert.preview") })).toBeDisabled();
  });

  await test.step("the asset comes from the catalog's picker, the recipient from your wallets and the address book", async () => {
    await pickTarget(page, dialog, "UNI");
    await expect(recipient(dialog, /^Spare address/)).toBeVisible();
    await expect(recipient(dialog, /^Cold storage \(Ledger\)/)).toBeVisible();
    await recipient(dialog, /^Cold storage \(Ledger\)/).click();
    await expect(dialog.getByRole("button", { name: t("convert.preview") })).toBeEnabled();
  });

  await test.step("the review shows each input's quote and fees, where it goes, and that nothing is sent in paper mode", async () => {
    await dialog.getByRole("button", { name: t("convert.preview") }).click();
    const legs = dialog.getByRole("list", { name: t("convert.inputs") });
    await expect(legs.getByRole("listitem")).toHaveCount(1);
    await expect(legs).toContainText("1,850.4 USDC");
    await expect(legs).toContainText(/About .* UNI/);
    await expect(legs).toContainText("Price impact");
    await expect(dialog).toContainText("Cold storage (Ledger)");
    await expect(dialog).toContainText(t("convert.paper"));
    await expect(dialog.getByRole("button", { name: t("convert.confirm") })).toBeEnabled();
  });

  await test.step("confirming follows each input until it is done", async () => {
    await dialog.getByRole("button", { name: t("convert.confirm") }).click();
    await expect(dialog.getByText(t("convert.progress", { done: 0, total: 1 }))).toBeVisible();
    await expect(dialog.getByRole("listitem").getByText(t("convert.status.done"))).toBeVisible();
    await expect(dialog.getByText(t("convert.progress", { done: 1, total: 1 }))).toBeVisible();
    await expect(dialog).toContainText(t("wallets.withdraw.noFundsMoved"));
    await dialog.getByRole("button", { name: t("common.done") }).click();
    await expect(dialog).toBeHidden();
  });
});

test("convert and send: a failure is told by the window while it is open, by a pop-up after", async ({ page }) => {
  const dialog = await openConvert(page);
  await tick(dialog, "USDC").click();
  await pickTarget(page, dialog, "UNI");
  await recipient(dialog, /^Cold storage \(Ledger\)/).click();
  await dialog.getByRole("button", { name: t("convert.preview") }).click();
  await dialog.getByRole("button", { name: t("convert.confirm") }).click();
  await expect(dialog.getByRole("list").getByText(t("convert.status.done"))).toBeVisible();

  /** The server says that the conversion's swap failed, for the `attempts`-th time. */
  const fail = (attempts: number) =>
    page.evaluate(async (attempts) => {
      const { items } = (await (await fetch("/api/executions?limit=500")).json()) as { items: { kind: string; groupId?: string | null }[] };
      const swap = items.find((e) => e.kind === "manual_buy" && e.groupId);
      const execution = { ...swap, attempts, status: "failed", dvfCode: "DVF-BUY-001" };
      (window as unknown as { __mockEmit: (event: object) => void }).__mockEmit({ type: "execution", execution });
    }, attempts);
  const mark = page.locator("header [data-mascot]");
  const failed = page.locator("[data-sonner-toast]").filter({ has: page.locator('[data-mascot="sad"]') });
  await fail(8);
  await page.waitForTimeout(1_000);
  await expect(failed).toHaveCount(0);
  await expect(mark).not.toHaveAttribute("data-mascot", "sad");

  await dialog.getByRole("button", { name: t("common.done") }).click();
  await expect(dialog).toBeHidden();
  await fail(9);
  await expect(failed).toBeVisible();
  await expect(mark).toHaveAttribute("data-mascot", "sad");
});

test("convert and send: an input that fails its checks blocks the plan until the owner leaves it out", async ({ page }) => {
  const dialog = await openConvert(page);
  await tick(dialog, "USDC").click();
  // 50 USDC cannot carry the network fees of a conversion that is sent on.
  await dialog.getByRole("textbox", { name: t("convert.amount", { symbol: "USDC" }) }).fill("50");
  await tick(dialog, "LINK").click();
  await pickTarget(page, dialog, "UNI");
  await recipient(dialog, /^Spare address/).click();
  await dialog.getByRole("button", { name: t("convert.preview") }).click();

  const legs = dialog.getByRole("list", { name: t("convert.inputs") });
  await expect(legs.getByRole("listitem")).toHaveCount(2);
  await expect(legs.getByRole("alert")).toContainText(/Not possible: .*fee/i);
  await expect(dialog.getByRole("button", { name: t("convert.confirm") })).toBeDisabled();
  await expect(dialog).toContainText(t("convert.notReady"));

  await legs.getByRole("button", { name: t("convert.leaveOut") }).click();
  await expect(legs.getByRole("listitem")).toHaveCount(1);
  await expect(legs).toContainText("LINK");
  await expect(legs.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: t("convert.confirm") }).click();
  await expect(dialog.getByRole("listitem").getByText(t("convert.status.done"))).toBeVisible();
});

test("convert and send: a new address needs the master password and a name, and is flagged in the review", async ({ page }) => {
  const dialog = await openConvert(page);
  await tick(dialog, "LINK").click();
  await pickTarget(page, dialog, "UNI");
  await dialog.getByRole("radio", { name: t("convert.anotherAddress") }).click();
  const preview = dialog.getByRole("button", { name: t("convert.preview") });
  await expect(preview).toBeDisabled();
  await dialog.getByRole("textbox", { name: t("convert.newAddress") }).fill("0x1111111111111111111111111111111111111111");
  await expect(preview).toBeDisabled();
  await dialog.getByLabel(t("convert.masterPassword")).fill("correct horse battery staple");
  await dialog.getByRole("textbox", { name: t("convert.saveAs") }).fill("Friend");
  await expect(preview).toBeEnabled();
  await preview.click();
  await expect(dialog).toContainText(t("convert.newAddress"));
  await dialog.getByRole("button", { name: t("convert.confirm") }).click();
  await expect(dialog.getByRole("listitem").getByText(t("convert.status.done"))).toBeVisible();
});

test("closing a strategy can turn its pot into one asset and send it on", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: t("strategies.card.more", { name: "Solana majors at $20" }) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("strategies.card.close")}`) }).click();
  const dialog = page.getByRole("alertdialog", { name: t("strategies.close.title", { name: "Solana majors at $20" }) });
  const confirm = dialog.getByRole("button", { name: t("strategies.close.confirm") });

  await dialog.getByRole("radio", { name: new RegExp(`^${t("convert.close.option")}`) }).click();
  // Not until the asset and the recipient are chosen.
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("combobox").click();
  const picker = page.getByRole("dialog", { name: t("convert.pickAsset") });
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill("JUP");
  await pickerOption(picker, "JUP").click();
  await expect(picker).toBeHidden();
  await dialog
    .getByRole("radiogroup", { name: t("convert.to") })
    .getByRole("radio", { name: new RegExp(`^${t("convert.keep")}`) })
    .click();
  // The pot's conversion as it would run now.
  await expect(dialog.getByRole("list", { name: t("convert.inputs") })).toContainText("SOL");
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByText(t("strategies.close.archived", { name: "Solana majors at $20" }))).toBeVisible();
  await expect(page.getByText(/Converting the pot/)).toBeVisible();
});
