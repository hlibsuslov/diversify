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
  const networks = dialog.getByRole("radiogroup", { name: t("baskets.dialog.chain"), exact: true });
  const tests = dialog.getByRole("button", { name: t("baskets.dialog.testNetworks") });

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

  await test.step("a saved basket names its chain and offers no other", async () => {
    await page.keyboard.press("Escape");
    // A changed form asks before it closes; nothing here is worth keeping.
    const discard = page.getByRole("button", { name: t("drafts.discard") });
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await page
      .getByRole("button", { name: /^Edit / })
      .first()
      .click();
    const edit = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    await expect(edit.getByText(t("baskets.dialog.chainFixed"), { exact: false })).toBeVisible();
    await expect(edit.getByRole("radio")).toHaveCount(0);
  });
});
