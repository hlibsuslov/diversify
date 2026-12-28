import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { chooseStrategySection, createStrategy } from "../support/app.ts";
import { basketRow, openRow } from "../support/basket.ts";
import { t } from "../support/i18n.ts";

// Chain lanes (docs/CHAIN_LANES.md, phase 2): the panel shows a basket across chains, the addresses to deposit to, and what each lane holds.

const LANES = "Gold and Visa across chains";
const EVM = "0x6F2c8A41d09B7e35C1a8E4b7D3f9026A5c1B8e47";
const SOL = "Hq3Tn7WvXk2RbYd9LpFz5sMcAe8UjGo4NiVt6KxBrZwD";
/** The name of a lane's section in the next-batch preview, whatever its chain. */
const LANE_REGION = new RegExp(`^${t("strategies.preview.lane", { chain: ".+" })}$`);

test("deposit tab: one address for the chains that share it, one for Solana, and a note on what is split", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();

  await expect(dialog.getByText(t("strategies.send.one"), { exact: true })).toBeVisible();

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
  await expect(dialog.getByText(t("strategies.send.one"))).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: t("explorer.copyAddress") })).toHaveCount(1);
});

test("overview: what each lane holds, what is owed to it and what it waits for; pot entries name their chain", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });

  const solana = lanes.getByRole("listitem").filter({ has: page.getByText("Solana", { exact: true }) });
  await expect(solana).toContainText("$6.20");
  await expect(solana).toContainText(t("strategies.lanes.waitingBelow", { have: "$40.00", need: "$50.00" }));

  // Two owed amounts on one lane say where each comes from; one that never moves says so.
  const bsc = lanes.getByRole("listitem").filter({ has: page.getByText("BNB Chain", { exact: true }) });
  // Within the fee limit is not "ready to move": it moves when the lane needs it, and the line says when (issue #60).
  await expect(bsc).toContainText("Goes when $25.00 is saved up");
  await expect(bsc).toContainText(t("strategies.lanes.never", { have: "$4.10" }));
  await expect(bsc).toContainText(t("strategies.lanes.from", { coin: "USDT", chain: "Solana" }));

  const pot = dialog.getByRole("list", { name: t("strategies.status.pot") });
  await expect(pot.getByRole("listitem")).toHaveCount(2);
  await expect(pot.getByRole("listitem").filter({ hasText: "Solana" })).toContainText("6.2 USDC");

  // A strategy on one chain has no lanes list.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Daily BNB DeFi", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Daily BNB DeFi" }).getByRole("region", { name: t("strategies.lanes.title") })).toHaveCount(0);
});

test("next-batch preview: a section per lane, its own chain first, each with its buys, fee and delivery or what it waits for", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await dialog.getByRole("button", { name: t("strategies.overview.previewNext") }).click();
  const preview = dialog.getByRole("region", { name: t("strategies.overview.previewTitle") });
  const section = (chain: string) => preview.getByRole("region", { name: t("strategies.preview.lane", { chain }), exact: true });
  // The strategy's own chain may start open (a wide window); the others are closed.
  const openRows = async () => {
    for (const chain of ["Ethereum", "Solana", "BNB Chain"]) {
      const details = section(chain).locator("details").first();
      if ((await details.getAttribute("open")) === null) await details.locator("> summary").click();
    }
  };

  await test.step("one section per chain of the basket, the strategy's own chain on top", async () => {
    const sections = preview.getByRole("region", { name: LANE_REGION });
    await expect(sections).toHaveCount(3);
    const names = ["Ethereum", "Solana", "BNB Chain"].map((chain) => t("strategies.preview.lane", { chain }));
    await expect.poll(() => sections.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")))).toEqual(names);
  });

  await test.step("a lane with money shows its size, fee, buys and where they go, on its own chain", async () => {
    await openRows();
    const ethereum = section("Ethereum");
    await expect(ethereum.getByText(t("strategies.preview.feeShare", { pct: "3.4%" }), { exact: true })).toBeVisible();
    await expect(ethereum.getByRole("region", { name: t("strategies.preview.buys") }).getByRole("heading", { name: "XAUt", exact: true })).toBeVisible();
    await expect(ethereum.getByRole("region", { name: t("strategies.preview.delivery.title") }).getByText("Ethereum", { exact: true })).toBeVisible();
    await expect(ethereum).not.toContainText("waiting to move");

    const solana = section("Solana");
    await expect(solana.getByRole("region", { name: t("strategies.preview.buys") }).getByRole("heading", { name: "Vx", exact: true })).toBeVisible();
    await expect(solana.getByRole("region", { name: t("strategies.preview.delivery.title") }).getByText("Solana", { exact: true })).toBeVisible();
    await expect(solana.getByText(t("financialStatus.waiting"), { exact: true })).toBeVisible();
  });

  await test.step("what is owed to a lane is told on it, with what it waits for", async () => {
    await expect(section("Solana")).toContainText(t("strategies.lanes.waitingBelow", { have: "$40.00", need: "$50.00" }));
  });

  await test.step("a lane with nothing to buy shows no size, fee or delivery, only what is owed to it", async () => {
    const bsc = section("BNB Chain");
    await expect(bsc.getByText(t("strategies.preview.nothing"), { exact: true })).toBeVisible();
    await expect(bsc).toContainText("Goes when $25.00 is saved up");
    await expect(bsc).toContainText(t("strategies.lanes.never", { have: "$4.10" }));
    await expect(bsc).toContainText(t("strategies.lanes.from", { coin: "USDT", chain: "Solana" }));
    await expect(bsc.getByText(t("strategies.preview.size"), { exact: true })).toHaveCount(0);
    await expect(bsc.getByRole("region", { name: t("strategies.preview.delivery.title") })).toHaveCount(0);
  });

  await test.step("at 360 px nothing runs off the side", async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await expect.poll(() => preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  });
});

test("next-batch preview: a strategy on one chain has one plan and no chain sections", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("button", { name: t("strategies.overview.previewNext") }).click();
  const preview = dialog.getByRole("region", { name: t("strategies.overview.previewTitle") });
  await expect(preview.getByRole("region", { name: t("strategies.preview.buys") })).toHaveCount(1);
  await expect(preview.getByRole("region", { name: LANE_REGION })).toHaveCount(0);
});

test("basket: every row of a basket across chains names its chain and why; a token found on another chain joins with it", async ({ page }) => {
  await page.goto("/strategies/baskets");

  await test.step("a basket on several chains shows each row's chain, with the engine's reason", async () => {
    await expect(
      page
        .getByRole("list", { name: t("baskets.table.chains") })
        .filter({ has: page.getByRole("listitem").nth(2) })
        .first(),
    ).toBeVisible();
    await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    await expect(basketRow(dialog, 3)).toContainText("Solana");
    await expect(await openRow(dialog, "Vx")).toContainText("Cheapest place");
    await expect(basketRow(dialog, 4)).toContainText("BNB Chain");
    await expect(basketRow(dialog, 1)).toContainText("Ethereum");
    // The first Escape closes the open details, the second the window.
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("region", { name: t("baskets.editor.details", { name: "Vx" }), exact: true })).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("the finder adds an option on another chain: the row gets that chain, and it is saved", async () => {
    await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    // Every row names its chain, also while every token is on the basket's own; the reason waits in the row's details.
    await expect(basketRow(dialog, 1)).toContainText("Ethereum");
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
    // The asset first, then the window.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // NVDA's only token on this basket's chain is halted: nothing is suggested in its place.
    const nvdaDetails = await openRow(dialog, "NVDAx");
    await nvdaDetails.getByText(t("baskets.editor.compareRoutes")).click();
    await expect(nvdaDetails.getByTestId("chain-comparison")).toBeVisible();
    await expect(added.getByTestId("same-company")).toHaveCount(0);

    await dialog.getByRole("button", { name: t("baskets.dialog.save") }).click();
    // The strategies on this basket had one chain: the save asks who carries money to the new one.
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("strategies.send.own") })
      .click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.updated"))).toBeVisible();
    await expect(
      page
        .getByRole("list", { name: t("baskets.table.chains") })
        .filter({ has: page.getByRole("listitem").nth(1) })
        .first(),
    ).toBeVisible();
  });
});

test("settings: moving money between a strategy's chains, once off, needs bridging first, asks before turning on, and keeps its caps", async ({ page }) => {
  await page.goto("/settings/cross-chain?mock=lanes-off");
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  const lanes = card.getByRole("switch", { name: t("settings.crossChain.autoLanes") });
  // By keyboard: the toasts of the steps before can lie over the button, and they stay for as long as the pointer is on them.
  const save = card.getByRole("button", { name: t("settings.form.save") });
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
    await save.press("Enter");
    await expect(page.getByText(t("settings.crossChain.saved"))).toBeVisible();
    await expect(card.locator("#cc-in-transit")).toHaveValue("250");
    await expect(card.locator("#cc-daily")).toHaveValue("400.5");
  });

  await test.step("a cap that is not an amount is refused before anything is sent", async () => {
    await card.locator("#cc-daily").fill("-3");
    await save.press("Enter");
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
  await pickFamilyAddresses(page, dialog);
  await createStrategy(dialog);

  const saved = page.getByRole("dialog", { name: "E2E lanes" });
  await expect(saved.getByRole("tab", { name: t("strategies.dialog.tabDeposit") })).toHaveAttribute("aria-selected", "true");
  await expect(saved.getByRole("region", { name: "Ethereum · BNB Smart Chain" })).toBeVisible();
  await expect(saved.getByRole("region", { name: "Solana", exact: true })).toBeVisible();
  await expect(saved.getByRole("heading", { name: t("strategies.send.title") })).toBeVisible();
});

// Delivery per chain family (docs/CHAIN_LANES.md, "Delivery and withdrawals"): each lane sends what it buys on its own chain to an
// address of its family, so a forwarding strategy asks for one address per family and the EVM one must be saved for both its chains.
const COLD = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";
const EVM_FAMILY = "Ethereum · BNB Smart Chain";

/** The EVM address from the book (saved for Ethereum only) is saved for BNB Smart Chain too, then the Solana address is picked. */
async function pickFamilyAddresses(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole("combobox", { name: EVM_FAMILY, exact: true }).click();
  await page.getByRole("option", { name: /^Cold storage \(Ledger\)/ }).click();
  await dialog.getByRole("button", { name: t("strategies.destination.addFor", { chain: "BNB Smart Chain" }) }).click();
  const add = page.getByRole("dialog", { name: t("wallets.addDest.title") });
  await add.getByLabel(t("wallets.addDest.name"), { exact: true }).fill("Cold storage (BNB)");
  await add.getByLabel(t("wallets.addDest.address"), { exact: true }).fill(COLD);
  await add.getByLabel(t("wallets.addDest.confirmLabel"), { exact: true }).fill(COLD.slice(-4));
  await add.getByLabel(t("wallets.addDest.password"), { exact: true }).fill("a master password");
  await add.getByRole("button", { name: t("common.add"), exact: true }).click();
  await expect(add).toBeHidden();
  await expect(dialog.getByRole("button", { name: t("strategies.destination.addFor", { chain: "BNB Smart Chain" }) })).toHaveCount(0);

  await dialog.getByRole("combobox", { name: "Solana", exact: true }).click();
  await page.getByRole("option", { name: /^Phantom \(Solana\)/ }).click();
}

test("destination: a basket across chain families takes one address per family, saved for each of its chains, and Save waits for them", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await chooseStrategySection(dialog, "destination");
  await dialog
    .getByRole("radiogroup", { name: t("strategies.destination.aria") })
    .getByRole("radio", { name: t("strategies.destination.forwardShort") })
    .click();

  await test.step("one picker per family replaces the single one; Save names what is missing", async () => {
    await expect(dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") })).toHaveCount(0);
    const evm = dialog.getByRole("combobox", { name: EVM_FAMILY, exact: true });
    const solana = dialog.getByRole("combobox", { name: "Solana", exact: true });
    await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(dialog.getByText(t("strategies.errors.forward"))).toBeVisible();
    await expect(dialog.getByText(t("strategies.errors.forwardFamily", { chains: "Solana" }))).toBeVisible();
    await expect(evm).toHaveAttribute("aria-invalid", "true");
    await expect(solana).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeHidden();
  });

  await test.step("an address saved for Ethereum only is not enough for BNB Smart Chain: Save says where it is still missing", async () => {
    await dialog.getByRole("combobox", { name: EVM_FAMILY, exact: true }).click();
    // Solana's own addresses are not offered for an EVM family.
    await expect(page.getByRole("option", { name: /^Phantom/ })).toHaveCount(0);
    await page.getByRole("option", { name: /^Cold storage \(Ledger\)/ }).click();
    await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    // One way to say it: the row stays invalid and its "Add for BNB Smart Chain" is both the reason and the fix.
    await expect(dialog.getByRole("combobox", { name: EVM_FAMILY, exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.getByRole("button", { name: t("strategies.destination.addFor", { chain: "BNB Smart Chain" }) })).toBeVisible();
    await expect(dialog.getByText(t("strategies.errors.forwardAlso", { chain: "BNB Smart Chain" }))).toBeHidden();
  });

  await test.step("saving it for BNB Smart Chain too and picking Solana's address lets Save through", async () => {
    await pickFamilyAddresses(page, dialog);
    await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
  });

  const card = page.locator("[data-slot=card]").filter({ has: page.getByRole("button", { name: LANES, exact: true }) });
  await test.step("the card names the first address and counts the other; the overview names each with the chains it serves", async () => {
    await expect(card.getByRole("list", { name: t("strategies.cards.rules") })).toContainText(`${t("strategies.destination.sendTo")} Cold storage (Ledger)`);
    await expect(card.getByRole("list", { name: t("strategies.cards.rules") })).toContainText("+1");
    await page.getByRole("button", { name: LANES, exact: true }).click();
    const reopened = page.getByRole("dialog", { name: LANES });
    await reopened.getByRole("tab", { name: t("strategies.dialog.tabOverview") }).click();
    const delivery = reopened.getByRole("region", { name: t("strategies.destination.title") });
    await expect(delivery.getByText(EVM_FAMILY, { exact: true })).toBeVisible();
    await expect(delivery.getByText("Cold storage (Ledger)")).toBeVisible();
    await expect(delivery.getByText("Solana", { exact: true })).toBeVisible();
    await expect(delivery.getByText("Phantom (Solana)")).toBeVisible();
  });

  await test.step("holding needs no address of either family", async () => {
    const reopened = page.getByRole("dialog", { name: LANES });
    await reopened.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await chooseStrategySection(reopened, "destination");
    await reopened
      .getByRole("radiogroup", { name: t("strategies.destination.aria") })
      .getByRole("radio", { name: t("strategies.destination.holdShort") })
      .click();
    await reopened.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    await expect(card.getByRole("list", { name: t("strategies.cards.rules") })).toContainText(t("strategies.destination.hold"));
  });
});

test("overview: each chain's pot is measured against the strategy's amount; the sum is measured against nothing", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  const summary = dialog.getByRole("region", { name: t("strategies.overview.summary") });
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });
  const target = t("strategies.status.ofTarget", { target: "$25.00" });
  await expect(lanes.getByText(target)).toHaveCount(3);
  await expect(lanes.getByRole("progressbar")).toHaveCount(3);
  await expect(summary.getByText(target)).toHaveCount(3);
  await expect(summary.getByText(t("strategies.lanes.acrossChains"), { exact: true })).toBeVisible();
  await expect(summary.getByText(t("strategies.schedule.thresholdPerChain", { amount: "$25.00" }), { exact: true }).first()).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("basket: a token on a second chain is answered with the same company on the basket's own", async ({ page }) => {
  // A Solana basket and Tesla from Ethereum, where the network fee alone rules out a small buy.
  await page.goto("/strategies/baskets?mock=small,same");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await dialog.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const finder = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await finder.getByLabel(t("baskets.finder.searchLabel")).fill("TSLA");
  await finder.getByRole("button", { name: /^TSLA/ }).first().click();
  // The finder opens at the row's own $2.50, where Ethereum's fee rules it out; at $10 it can be added.
  await finder.getByLabel(t("baskets.finder.amount")).fill("10");
  await finder.getByRole("button", { name: t("baskets.finder.addLabel", { name: "xStocks · Ethereum" }) }).click();

  const added = basketRow(dialog, 3);
  // The offer is in the row's details, under the comparison.
  await openRow(dialog, "TSLAx");
  await expect(added.getByTestId("same-company")).toContainText("TSLAx on Solana");
  await added.getByRole("button", { name: t("baskets.sameCompany.use", { symbol: "TSLAx" }) }).click();
  await expect(added.getByTestId("same-company")).toHaveCount(0);
});
