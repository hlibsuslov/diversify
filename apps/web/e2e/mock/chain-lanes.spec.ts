import { expect, test } from "../support/fixtures.ts";
import { chooseStrategySection } from "../support/app.ts";
import { basketRow } from "../support/basket.ts";
import { t, tPlural } from "../support/i18n.ts";

// Chain lanes (docs/CHAIN_LANES.md, phase 2): the panel shows a basket across chains, the addresses to deposit to, and what each lane holds.

const LANES = "Gold and Visa across chains";
const EVM = "0x6F2c8A41d09B7e35C1a8E4b7D3f9026A5c1B8e47";
const SOL = "Hq3Tn7WvXk2RbYd9LpFz5sMcAe8UjGo4NiVt6KxBrZwD";

test("deposit tab: one address for the chains that share it, one for Solana, and a note on what is split", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();

  await expect(dialog.getByText(t("strategies.lanes.splitNote"), { exact: true })).toBeVisible();

  const evm = dialog.getByRole("region", { name: "Ethereum · BNB Smart Chain" });
  await expect(evm.getByText(EVM, { exact: true })).toBeVisible();
  await expect(evm.getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();
  await expect(evm.getByRole("img", { name: t("strategies.deposit.qr", { chain: "Ethereum · BNB Smart Chain" }) })).toBeVisible();

  const solana = dialog.getByRole("region", { name: "Solana", exact: true });
  await expect(solana.getByText(SOL, { exact: true })).toBeVisible();
  await expect(solana.getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();

  // Each lane's wallet pays its own fees: the fee rows name the coin of each chain.
  await expect(evm.getByText(t("strategies.fees.enough", { symbol: "ETH" }))).toBeVisible();
  await expect(evm.getByText(t("strategies.fees.enough", { symbol: "BNB" }))).toBeVisible();
  await expect(solana.getByText(t("strategies.fees.enough", { symbol: "SOL" }))).toBeVisible();
});

test("deposit tab: a strategy on one chain keeps its one address and shows no split note", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  await expect(dialog.getByRole("heading", { name: t("strategies.deposit.title") })).toBeVisible();
  await expect(dialog.getByText(t("strategies.lanes.splitNote"))).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: t("explorer.copyAddress") })).toHaveCount(1);
});

test("overview: what each lane holds, what is owed to it and what it waits for; pot entries name their chain", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });

  const solana = lanes.getByRole("listitem").filter({ has: page.getByText("Solana", { exact: true }) });
  await expect(solana).toContainText("$6.20");
  await expect(solana.getByText(t("strategies.lanes.owed", { chain: "Solana", usd: "$40.00" }), { exact: true })).toBeVisible();
  await expect(solana).toContainText(t("strategies.lanes.waits", { min: "$50.00" }));

  // Two owed amounts on one lane say where each comes from; one that never moves says so.
  const bsc = lanes.getByRole("listitem").filter({ has: page.getByText("BNB Chain", { exact: true }) });
  await expect(bsc).toContainText(t("strategies.lanes.ready"));
  await expect(bsc).toContainText(t("strategies.lanes.never"));
  await expect(bsc).toContainText(t("strategies.lanes.from", { coin: "USDT", chain: "Solana" }));

  const pot = dialog.getByRole("list", { name: t("strategies.status.pot") });
  await expect(pot.getByRole("listitem")).toHaveCount(2);
  await expect(pot.getByRole("listitem").filter({ hasText: "Solana" })).toContainText("6.2 USDC");

  // A strategy on one chain has no lanes list.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Daily BNB DeFi", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Daily BNB DeFi" }).getByRole("region", { name: t("strategies.lanes.title") })).toHaveCount(0);
});

test("basket: every row of a basket across chains names its chain and why; a token found on another chain joins with it", async ({ page }) => {
  await page.goto("/strategies/baskets");

  await test.step("a basket on several chains shows each row's chain, with the engine's reason", async () => {
    await expect(page.getByText(tPlural("baskets.card.chains", 3), { exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    await expect(basketRow(dialog, 3)).toContainText("Solana");
    await expect(basketRow(dialog, 3)).toContainText("Cheapest place");
    await expect(basketRow(dialog, 4)).toContainText("BNB Chain");
    await expect(basketRow(dialog, 1)).toContainText("Ethereum");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("the finder adds an option on another chain: the row gets that chain, and it is saved", async () => {
    await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    // Nothing names a chain while every token is on the basket's own.
    await expect(dialog.getByText("Cheapest place")).toHaveCount(0);

    await dialog.getByRole("button", { name: t("baskets.finder.trigger") }).click();
    const finder = page.getByRole("dialog", { name: t("baskets.finder.title") });
    await finder.getByLabel(t("baskets.finder.searchLabel")).fill("NVDA");
    await finder.getByRole("button", { name: /^NVDA/ }).first().click();
    // A halted token can't be added; a token on BNB Smart Chain can.
    await finder.getByRole("button", { name: t("baskets.finder.addLabel", { name: "xStocks · BNB Smart Chain" }) }).click();
    await expect(finder).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.foundAdded", { name: "NVDAx", chain: "BNB Chain" }))).toBeVisible();

    const added = basketRow(dialog, 4);
    await expect(added).toContainText("NVDAx");
    await expect(added).toContainText("BNB Chain");
    // Now the basket spans chains: the first row says its chain too.
    await expect(basketRow(dialog, 1)).toContainText("Ethereum");

    // Adding it again is refused: it is in the basket.
    await dialog.getByRole("button", { name: t("baskets.finder.trigger") }).click();
    await page
      .getByRole("dialog", { name: t("baskets.finder.title") })
      .getByLabel(t("baskets.finder.searchLabel"))
      .fill("NVDA");
    await page
      .getByRole("dialog", { name: t("baskets.finder.title") })
      .getByRole("button", { name: /^NVDA/ })
      .first()
      .click();
    await expect(
      page
        .getByRole("dialog", { name: t("baskets.finder.title") })
        .getByRole("button", { name: t("baskets.finder.addLabel", { name: "xStocks · BNB Smart Chain" }) }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");

    await dialog.getByRole("button", { name: t("baskets.dialog.save") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.updated"))).toBeVisible();
    await expect(page.getByText(tPlural("baskets.card.chains", 2), { exact: true })).toBeVisible();
  });
});

test("settings: moving money between a strategy's chains is off, needs bridging first, asks before turning on, and keeps its caps", async ({ page }) => {
  await page.goto("/settings");
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  const lanes = card.getByRole("switch", { name: t("settings.crossChain.autoLanes") });
  await expect(lanes).not.toBeChecked();
  await expect(lanes).toBeDisabled();
  await expect(card.getByText(t("settings.crossChain.autoLanesNeeds"))).toBeVisible();

  await test.step("bridging first, then the switch opens and asks", async () => {
    await card.getByRole("switch", { name: t("settings.crossChain.enable") }).click();
    await page
      .getByRole("alertdialog", { name: t("settings.crossChain.confirmTitle") })
      .getByRole("button", { name: t("settings.crossChain.confirmLabel") })
      .click();
    await expect(lanes).toBeEnabled();
    await lanes.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.crossChain.autoLanesConfirmTitle") });
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(lanes).not.toBeChecked();
    await lanes.click();
    await page
      .getByRole("alertdialog", { name: t("settings.crossChain.autoLanesConfirmTitle") })
      .getByRole("button", { name: t("settings.crossChain.autoLanesConfirmLabel") })
      .click();
    await expect(lanes).toBeChecked();
  });

  await test.step("the caps start at $500 in transit and $1,000 a day, and save", async () => {
    await expect(card.locator("#cc-in-transit")).toHaveValue("500");
    await expect(card.locator("#cc-daily")).toHaveValue("1000");
    await card.locator("#cc-in-transit").fill("250");
    await card.locator("#cc-daily").fill("400.5");
    await card.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(page.getByText(t("settings.crossChain.saved"))).toBeVisible();
    await expect(card.locator("#cc-in-transit")).toHaveValue("250");
    await expect(card.locator("#cc-daily")).toHaveValue("400.5");
  });

  await test.step("a cap that is not an amount is refused before anything is sent", async () => {
    await card.locator("#cc-daily").fill("-3");
    await card.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(card.getByText(t("settings.crossChain.usdRange"))).toBeVisible();
    await card.locator("#cc-daily").fill("400.5");
  });

  await test.step("turning it off needs no question", async () => {
    await lanes.click();
    await expect(page.getByText(t("settings.crossChain.autoLanesOffToast"))).toBeVisible();
    await expect(lanes).not.toBeChecked();
  });
});

test("a new strategy on a basket across chains gets an address for each chain, listed on its deposit tab", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E lanes");
  await dialog.getByRole("button", { name: t("strategies.form.next", { section: t("strategies.source.title") }) }).click();
  await dialog.getByRole("button", { name: t("strategies.form.next", { section: t("strategies.allocation.title") }) }).click();
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: "Gold and Visa" }).click();
  await chooseStrategySection(dialog, "destination");
  await dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") }).click();
  await page.getByRole("option", { name: /^Cold storage \(Ledger\)/ }).click();
  await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();

  const saved = page.getByRole("dialog", { name: "E2E lanes" });
  await expect(saved.getByRole("tab", { name: t("strategies.dialog.tabDeposit") })).toHaveAttribute("aria-selected", "true");
  await expect(saved.getByRole("region", { name: "Ethereum · BNB Smart Chain" })).toBeVisible();
  await expect(saved.getByRole("region", { name: "Solana", exact: true })).toBeVisible();
  await expect(saved.getByText(t("strategies.lanes.splitNote"))).toBeVisible();
});
