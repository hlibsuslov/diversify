import { expect, test } from "../support/fixtures.ts";
import { basketRow, openRow } from "../support/basket.ts";
import { t } from "../support/i18n.ts";

// The chain comparison outside the finder: a basket row, the basket's summary line and the token picker (docs/ASSET_PLACEMENT.md).

test("basket: one line says which chains the money goes to and what limits it; a row opens its comparison and can switch", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  // The basket's chains and what limits the batch: the rail's lines (one line in the window before the rail).
  const chains = dialog.getByTestId("basket-chains").or(dialog.getByTestId("basket-places"));
  // What moving a share costs comes a moment later, between the chain and its share.
  await expect(chains).toContainText(/Ethereum.*?55%/);
  await expect(chains).toContainText(/Solana.*?30%/);
  await expect(dialog.getByTestId("basket-limit").or(dialog.getByTestId("basket-places"))).toContainText("1 token not measured yet");

  await dialog.getByRole("textbox", { name: t("liquidity.batch.label") }).fill("200");
  const row = basketRow(dialog, 1);
  // The comparison is in the row's details, with the engine's reason over it.
  const details = await openRow(dialog, "XAUt");
  await expect(details).toContainText("Cheapest place");
  await details.getByText(t("baskets.editor.compareRoutes")).click();
  const comparison = details.getByTestId("chain-comparison");
  await expect(comparison.getByRole("listitem").first()).toContainText(t("compare.current"));
  await comparison.getByRole("button", { name: t("compare.useLabel", { name: "Paxos · Ethereum" }) }).click();
  // "Use" changes the row's token, and the details stay open on the new one.
  await expect(row).toContainText("PAXG");
  const now = dialog.getByRole("region", { name: t("baskets.editor.details", { name: "PAXG" }), exact: true });
  await expect(
    now
      .getByTestId("chain-comparison")
      .getByRole("listitem")
      .filter({ hasText: t("compare.current") }),
  ).toContainText("Paxos");
});

test("picker: the token searched for says where it is best bought, and its options can be picked from the comparison", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  const editor = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  // A buy of a few dollars doesn't carry Ethereum's network fee: the options can be picked at a size that does.
  await editor.getByLabel("Typical batch, USD").fill("200");
  await editor.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = page.getByRole("dialog", { name: t("pickers.dialog.title") });
  await expect(picker.getByRole("option").first()).toBeVisible();
  await expect(picker.getByTestId("picker-places")).toHaveCount(0);

  await picker.getByRole("combobox").fill("XAUt");
  const places = picker.getByTestId("picker-places");
  await expect(places).toContainText("best on Ethereum");
  await places.getByRole("button", { name: t("compare.show") }).click();
  await places.getByRole("button", { name: t("compare.pickLabel", { name: "Paxos · Ethereum" }) }).click();
  await expect(picker.getByRole("list", { name: t("pickers.dialog.picked") })).toContainText("PAXG");
});

test("picker: the comparison line waits with a placeholder, and says so when the chains couldn't be compared", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  // The mock answers at once: hold its placement answers back, then refuse them.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    const answered = new Promise<void>((r) => Object.assign(window, { answerPlacement: r }));
    window.fetch = async (input, init) => {
      if (!String(input instanceof Request ? input.url : input).endsWith("/api/assets/placement")) return real(input, init);
      await answered;
      return new Response(JSON.stringify({ error: "rate_limited", message: "Too many requests" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    };
  });
  await page
    .getByRole("dialog", { name: t("baskets.dialog.editTitle") })
    .getByRole("button", { name: t("baskets.dialog.addToken") })
    .click();
  const picker = page.getByRole("dialog", { name: t("pickers.dialog.title") });
  await picker.getByRole("combobox").fill("XAUt");
  const places = picker.getByTestId("picker-places");
  await expect(places.locator("[data-slot=skeleton]")).toBeVisible();
  await page.evaluate(() => (window as unknown as { answerPlacement: () => void }).answerPlacement());
  await expect(places).toContainText(t("compare.failed", { name: "XAUt" }));
  await expect(places.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a phone: a basket row's comparison shows each liquidity chip whole, and a cost is named for a screen reader", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await dialog.getByRole("textbox", { name: t("liquidity.batch.label") }).fill("200");
  const details = await openRow(dialog, "XAUt");
  await expect(details).toContainText("Cheapest place");
  await details.getByText(t("baskets.editor.compareRoutes")).click();
  const comparison = details.getByTestId("chain-comparison");
  await expect(comparison.getByText(/\(.*%\) in total$/).first()).toBeAttached();
  await expect(comparison.locator("[data-slot=skeleton]")).toHaveCount(0);
  const cut = await comparison
    .getByRole("listitem")
    .locator(".truncate")
    .evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
  expect(cut).toEqual([]);
});
