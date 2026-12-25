import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #66: the basket's chain is a choice in view among the main networks; test networks and the simulator are folded under
// "Test networks", never the first choice. A saved basket's chain is shown, not offered.

test("basket chain: main networks first, test networks folded away, fixed once saved", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  const networks = dialog.getByRole("radiogroup", { name: t("baskets.dialog.baseNetwork"), exact: true });
  const tests = dialog.getByRole("button", { name: t("baskets.dialog.testNetworks") });

  await test.step("a new basket starts empty: what to do is said where the rows will be, and Create waits for a token", async () => {
    await expect(dialog.getByRole("heading", { name: t("baskets.editor.empty") })).toBeVisible();
    await expect(dialog.getByText(t("baskets.finder.desc"))).toBeVisible();
    await expect(dialog.getByRole("button", { name: t("baskets.finder.trigger") })).toBeEnabled();
    await expect(dialog.getByRole("button", { name: t("baskets.dialog.addToken") })).toBeEnabled();
    await expect(dialog.getByRole("listitem")).toHaveCount(0);
    const create = dialog.getByRole("button", { name: t("baskets.dialog.create") });
    await expect(create).toBeDisabled();
    await expect(create).toHaveAccessibleDescription(t("baskets.dialog.addOne"));
  });

  await test.step("the main networks are in view, Ethereum chosen; the simulator is not", async () => {
    await expect(networks.getByRole("radio")).toHaveText(["Ethereum", "BNB Chain", "Solana"]);
    await expect(networks.getByRole("radio", { name: "Ethereum" })).toHaveAttribute("aria-checked", "true");
    await expect(tests).toHaveAttribute("aria-expanded", "false");
    await expect(dialog.getByRole("radio", { name: "Simulator" })).toHaveCount(0);
  });

  await test.step("a test network is one click further, and choosing it leaves no main network chosen", async () => {
    await tests.click();
    await expect(tests).toHaveAttribute("aria-expanded", "true");
    const simulator = dialog.getByRole("radio", { name: "Simulator" });
    await simulator.click();
    await expect(simulator).toHaveAttribute("aria-checked", "true");
    await expect(networks.getByRole("radio", { name: "Ethereum" })).toHaveAttribute("aria-checked", "false");
    await networks.getByRole("radio", { name: "Solana" }).click();
    await expect(simulator).toHaveAttribute("aria-checked", "false");
  });

  await test.step("a draft on a test network opens with Test networks unfolded", async () => {
    await dialog.getByRole("radio", { name: "Simulator" }).click();
    // The draft is kept in this browser, so the window closes without asking.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page
      .getByRole("button", { name: t("baskets.page.newBasket") })
      .first()
      .click();
    await expect(tests).toHaveAttribute("aria-expanded", "true");
    await expect(dialog.getByRole("radio", { name: "Simulator" })).toHaveAttribute("aria-checked", "true");
    await dialog.getByRole("button", { name: t("drafts.discard") }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("drafts.discard") })
      .click();
    await expect(dialog.getByRole("radio", { name: "Ethereum" })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("a saved basket names its chain and offers no other", async () => {
    await page
      .getByRole("button", { name: /^Edit / })
      .first()
      .click();
    const edit = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    // The fixed chain is said where the chain is, and read out with it.
    await expect(edit.getByRole("group", { name: t("baskets.dialog.baseNetwork"), exact: true })).toHaveAccessibleDescription(t("baskets.dialog.chainFixed"));
    await expect(edit.getByRole("radio")).toHaveCount(0);
  });
});
