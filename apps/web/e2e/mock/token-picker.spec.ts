import { basketRow, pickerOption, tokenPicker, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Issue #28: the basket's token picker. On BNB Chain, "bnb" finds the chain's coin first (a basket holds it as WBNB),
// "nvidia" finds NVIDIA from every issuer under one heading, and several tokens are added in one go.

test("token picker: the coin first, a stock from every issuer, three tokens added at once", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("E2E picker");
  await dialog.getByRole("radio", { name: "BNB Chain" }).click();

  await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = tokenPicker(page);
  const search = picker.getByRole("combobox", { name: t("pickers.dialog.search") });
  // The search box has the focus, so typing starts at once.
  await expect(search).toBeFocused();
  const add = (n: number) => picker.getByRole("button", { name: tPlural("pickers.dialog.add", n) });
  const kind = (k: "crypto" | "stablecoin" | "stock") => picker.getByRole("group", { name: t(`pickers.dialog.kinds.${k}`), exact: true });

  await test.step("issue #65: the list is the basket's chain, grouped by kind, each row with its liquidity grade", async () => {
    await expect(picker.getByRole("radio", { name: "BNB Chain", exact: true })).toBeChecked();
    await expect(pickerOption(kind("crypto"), "CAKE")).toBeVisible();
    await expect(pickerOption(kind("stablecoin"), "USDT")).toBeVisible();
    // Unmeasured is said as much; looking at the list queues nothing.
    await expect(pickerOption(kind("crypto"), "CAKE")).toContainText(t("liquidity.unknown"));
  });

  await test.step('"bnb" shows BNB first, held as WBNB, and Enter picks it', async () => {
    await search.fill("bnb");
    const first = picker.getByRole("option").first();
    await expect(first).toContainText(t("pickers.dialog.heldAs", { wrapped: "WBNB", coin: "BNB" }));
    await expect(first).toHaveAccessibleName(/^BNB /);
    // WBNB is the coin's row, not a second one.
    await expect(pickerOption(picker, "WBNB")).toHaveCount(0);
    await search.press("Enter");
    await expect(first).toHaveAttribute("aria-selected", "true");
    await expect(add(1)).toBeEnabled();
  });

  await test.step('"nvidia" lists NVIDIA under one heading; the bStock waits under "not top 1000"', async () => {
    await search.fill("nvidia");
    const group = (issuers: number) =>
      picker.getByRole("group", {
        name: `${t("pickers.dialog.stockGroup", { name: "NVIDIA", ticker: "NVDA" })} · ${tPlural("pickers.dialog.issuers", issuers)}`,
      });
    await expect(group(2).getByRole("option")).toHaveCount(2);
    // A search keeps the closest match first, with no kind headings; each row names its issuer and its measured grade.
    await expect(kind("stock")).toHaveCount(0);
    await expect(pickerOption(group(2), "NVDAon")).toContainText(t("liquidity.deep"));
    await expect(pickerOption(group(2), "NVDAon")).toContainText("Ondo");
    await expect(pickerOption(group(2), "NVDAx")).toContainText("xStocks");
    const hidden = picker.getByRole("group", { name: new RegExp(`^${tPlural("pickers.dialog.hidden", 1, { n: 1000 })}`) });
    await expect(pickerOption(hidden, "NVDAB")).toContainText("bStocks");

    // Without the filter, the three issuers are one group.
    const topOnly = picker.getByRole("switch", { name: t("pickers.topOnlyLabel", { n: 1000 }) });
    await topOnly.click();
    await expect(topOnly).toHaveAttribute("aria-checked", "false");
    await expect(group(3).getByRole("option")).toHaveCount(3);
    await pickerOption(group(3), "NVDAB").click();
    await expect(pickerOption(group(3), "NVDAB")).toHaveAttribute("aria-selected", "true");
    // Back on, for the next picker: "Top 1000 only" is remembered.
    await topOnly.click();
    await expect(topOnly).toHaveAttribute("aria-checked", "true");
  });

  await test.step("rows carry no details to open: the arrows move and Enter picks", async () => {
    await search.fill("cake");
    const cake = pickerOption(picker, "CAKE");
    await expect(picker.getByRole("option").first()).toHaveAccessibleName(/^CAKE /);
    await expect(picker.getByRole("button", { name: /details/i })).toHaveCount(0);
    await search.press("Enter");
    await expect(cake).toHaveAttribute("aria-selected", "true");
  });

  await test.step("three tokens are added in one go: two fill the empty rows, the third is a new row", async () => {
    // The picked tokens wait as chips above the footer.
    await expect(picker.getByRole("list", { name: t("pickers.dialog.picked") }).getByRole("listitem")).toHaveCount(3);
    await add(3).click();
    await expect(picker).toBeHidden();
    await expect(basketRow(dialog, 1).getByRole("combobox")).toContainText("WBNB");
    await expect(basketRow(dialog, 1)).toContainText(t("baskets.dialog.heldAsWrapped", { coin: "BNB", wrapped: "WBNB" }));
    await expect(basketRow(dialog, 2).getByRole("combobox")).toContainText("NVDAB");
    await expect(basketRow(dialog, 3).getByRole("combobox")).toContainText("CAKE");
    // The new row gets an equal share; the weights still add up to 100%.
    await expect(weightOf(dialog, 1)).toHaveValue("33.34");
    await expect(weightOf(dialog, 2)).toHaveValue("33.33");
    await expect(weightOf(dialog, 3)).toHaveValue("33.33");
  });

  await test.step("a token already in the basket is marked and can't be added twice", async () => {
    await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
    await search.fill("cake");
    const cake = pickerOption(picker, "CAKE");
    await expect(cake).toContainText(t("pickers.dialog.inBasket"));
    await expect(cake).toBeDisabled();
    // The keyboard can't pick it either.
    await expect(picker.getByRole("option").first()).toHaveAccessibleName(/^CAKE /);
    await search.press("Enter");
    await expect(cake).toHaveAttribute("aria-selected", "false");
    await expect(picker.getByRole("button", { name: t("pickers.dialog.addNone") })).toBeDisabled();
    // Recent remembers the tokens just added on this network.
    await search.fill("");
    await picker.getByRole("radio", { name: t("pickers.dialog.recent") }).click();
    await expect(pickerOption(picker, "CAKE")).toBeVisible();
    await expect(pickerOption(picker, "NVDAB")).toBeVisible();
    await expect(pickerOption(picker, "WBNB")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(dialog).toBeVisible();
  });
});

test("basket picker keeps identical tickers on different networks and the rows keep their assigned weights", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("E2E cross-network basket");

  // Assign the second empty row to BNB Chain, then select the two same-symbol tokens in the opposite order.
  await basketRow(dialog, 2)
    .getByRole("button", { name: t("baskets.dialog.rowNetwork", { name: t("baskets.dialog.rowN", { n: 2 }) }) })
    .click();
  await page.getByRole("menuitemradio", { name: "BNB Chain", exact: true }).click();
  await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = tokenPicker(page);
  await picker.getByRole("radio", { name: t("baskets.page.allChains"), exact: true }).click();
  const search = picker.getByRole("combobox", { name: t("pickers.dialog.search") });
  await search.fill("USDT");
  const bsc = pickerOption(picker, "USDT").filter({ hasText: "BNB Chain" });
  const eth = pickerOption(picker, "USDT").filter({ hasText: "Ethereum" });
  await bsc.click();
  await eth.click();
  await expect(bsc).toHaveAttribute("aria-selected", "true");
  await expect(eth).toHaveAttribute("aria-selected", "true");
  await picker.getByRole("button", { name: tPlural("pickers.dialog.add", 2) }).click();
  await expect(picker).toBeHidden();

  for (const [index, chain] of [
    [1, "Ethereum"],
    [2, "BNB Chain"],
  ] as const) {
    const row = basketRow(dialog, index);
    await expect(row.getByRole("combobox")).toContainText("USDT");
    await expect(row.getByRole("button", { name: t("baskets.dialog.rowNetwork", { name: "USDT" }) })).toContainText(chain);
    await expect(weightOf(dialog, index)).toHaveValue("50");
  }

  // A new network for a filled row opens a token choice. Cancel leaves the existing token and network untouched.
  const first = basketRow(dialog, 1);
  await first.getByRole("button", { name: t("baskets.dialog.rowNetwork", { name: "USDT" }) }).click();
  await page.getByRole("menuitemradio", { name: "Solana", exact: true }).click();
  const replacement = page.getByRole("dialog", { name: t("baskets.dialog.chooseToken") });
  await expect(replacement).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(replacement).toBeHidden();
  await expect(first.getByRole("button", { name: t("baskets.dialog.rowNetwork", { name: "USDT" }) })).toContainText("Ethereum");

  await dialog.getByRole("button", { name: t("baskets.dialog.create") }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "E2E cross-network basket" }) }).click();
  const edit = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(basketRow(edit, 2).getByRole("button", { name: t("baskets.dialog.rowNetwork", { name: "USDT" }) })).toContainText("BNB Chain");
});
