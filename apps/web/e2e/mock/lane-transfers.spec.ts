import type { Locator, Page } from "@playwright/test";
import { goToSettingsPage, stillness } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Lane transfers (docs/CHAIN_LANES.md, phase 4) in the panel: the engine's own moves between a strategy's chains next to the owner's
// bridges, what to do with one that stopped, and how much of the caps the live ones use. The mock holds, for the strategy with lanes:
// a transfer in flight, one that stopped for the owner (with the two deposits its money may have arrived as), one delivered on paper,
// one delivered live, and one manual bridge.

const LANES = "Gold and Visa across chains";
const STUCK_TX = "0x7a1f3c9e5d2b84a60c9e1f73b5d8a24c6e0f19b37d5a8c42e1b60f93a7d4c825";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** How a route reads on a row: the arrow is for the eye, the word after it is for a screen reader. */
const route = (from: string, to: string) => `${from} → ${t("activity.arrowTo")} ${to}`;
const row = (page: Page, id: string) => page.locator(`[data-feed-row=transfer-${id}]`);
const rowButton = (page: Page, id: string) => row(page, id).locator("> div > button");

async function openRow(page: Page, id: string): Promise<Locator> {
  await rowButton(page, id).click();
  await expect(rowButton(page, id)).toHaveAttribute("aria-expanded", "true");
  await stillness(row(page, id));
  return row(page, id).locator("section");
}

async function openResolve(page: Page): Promise<Locator> {
  const details = await openRow(page, "br_stuck");
  await details.getByRole("button", { name: t("activity.transfers.resolve.action") }).click();
  const dialog = page.getByRole("dialog", { name: t("activity.transfers.resolve.title") });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("transfers: the tab lists the engine's moves and the owner's bridges, what needs the owner first", async ({ page }) => {
  await page.goto("/activity");
  await page
    .getByRole("navigation", { name: t("activity.view") })
    .getByRole("link", { name: t("activity.viewTransfers") })
    .click();
  await expect(page).toHaveURL(/transfers=1/);
  await expect(page.getByText(tPlural("activity.transfers.count", 5))).toBeVisible();

  await test.step("a stopped transfer, then the one in flight, under their own heading", async () => {
    const open = page.getByRole("region", { name: t("activity.transfers.open") });
    await expect(open.locator("[data-feed-row]")).toHaveCount(2);
    await expect(open.locator("[data-feed-row]").first()).toHaveAttribute("data-feed-row", "transfer-br_stuck");
    const stuck = rowButton(page, "br_stuck");
    await expect(stuck).toContainText(route("Ethereum", "Solana"));
    await expect(stuck).toContainText(t("activity.transfers.state.RECOVERY_REQUIRED"));
    await expect(stuck).toContainText(`${t("activity.transfers.auto")} · ${LANES}`);
    await expect(stuck).toContainText("60 USDC");
    await expect(rowButton(page, "br_flight")).toContainText(t("activity.transfers.state.BRIDGE_PENDING"));
  });

  await test.step("a paper transfer says so; a manual bridge is not marked automatic", async () => {
    const paper = rowButton(page, "br_paper");
    await expect(paper).toContainText(route("Ethereum", "BNB Chain"));
    await expect(paper).toContainText(t("mode.paperTag"));
    await expect(paper).toContainText(t("activity.transfers.state.DELIVERED"));
    const manual = rowButton(page, "br_manual");
    await expect(manual).toContainText(`${t("activity.manual")} · Main deposits`);
    await expect(manual).not.toContainText(t("activity.transfers.auto"));
    await expect(rowButton(page, "br_done")).toContainText(t("activity.transfers.auto"));
  });

  await test.step("one strategy's transfers only", async () => {
    await page.getByRole("combobox", { name: t("activity.strategy") }).click();
    await page.getByRole("option", { name: LANES }).click();
    await expect(page).toHaveURL(/strategy=/);
    await expect(page.getByText(tPlural("activity.transfers.count", 4))).toBeVisible();
    await expect(row(page, "br_manual")).toHaveCount(0);
  });
});

test("transfers: a stopped one says why and offers Resolve; the others do not", async ({ page }) => {
  await page.goto("/activity?transfers=1");
  const stuck = await openRow(page, "br_stuck");
  // Why, in plain words; the provider's own text waits in the error's details.
  const why = stuck.locator('[data-code="DVF-BRG-005"]');
  await expect(why).toContainText("Transfer needs recovery");
  await why.click();
  await page
    .getByTestId("error-popover")
    .getByRole("button", { name: t("help.errors.details") })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(t("help.errors.original")).click();
  await expect(dialog.getByText("Relay reported the order failed and no refund was found by the deadline")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(stuck.getByRole("button", { name: t("activity.transfers.resolve.action") })).toBeVisible();
  // The transactions are folded away until asked for.
  await expect(stuck.getByRole("button", { name: t("explorer.copyTx") })).toBeHidden();
  await stuck.getByText(t("activity.details.technical")).click();
  await expect(stuck.getByRole("button", { name: t("explorer.copyTx") })).toBeVisible();

  for (const id of ["br_flight", "br_paper", "br_done"]) {
    const details = await openRow(page, id);
    await expect(details.getByRole("button", { name: t("activity.transfers.resolve.action") })).toHaveCount(0);
  }
});

test("resolve: the server's refusals show inside the dialog; a deposit picked from the list settles it, and the caps follow", async ({ page }) => {
  await page.goto("/activity?transfers=1");
  const dialog = await openResolve(page);
  const settle = dialog.getByRole("button", { name: t("activity.transfers.resolve.settle") });
  await expect(settle).toBeDisabled();

  await test.step("a fill names the deposit on the destination wallet, which is offered and filled in", async () => {
    await dialog.getByRole("radio", { name: t("activity.transfers.resolve.arrived", { chain: "Solana" }) }).click();
    await expect(dialog.getByRole("list", { name: /^Seen on / }).getByRole("button")).toHaveCount(1);
    await expect(dialog.getByRole("textbox", { name: t("activity.transfers.resolve.txHash") })).toHaveValue(STUCK_TX);
    await expect(dialog.getByRole("textbox", { name: t("activity.transfers.resolve.amount") })).toHaveValue("59.84");
  });

  await test.step("a transaction the wallet has not recorded is refused, with what to do", async () => {
    await dialog.getByRole("textbox", { name: t("activity.transfers.resolve.txHash") }).fill("0xdeadbeef");
    await settle.click();
    const refusal = dialog.getByRole("alert");
    await expect(refusal).toContainText("This wallet has no deposit with that transaction yet");
    await expect(refusal).toContainText(t("activity.transfers.resolve.noDeposit"));
  });

  await test.step("an amount the wallet did not record is refused with the recorded one", async () => {
    await dialog
      .getByRole("list", { name: /^Seen on / })
      .getByRole("button")
      .click();
    await dialog.getByRole("textbox", { name: t("activity.transfers.resolve.amount") }).fill("59");
    await settle.click();
    await expect(dialog.getByRole("alert")).toContainText("The amount does not match the wallet's deposit. Check it.");
  });

  await test.step("missing fields are caught before anything is sent", async () => {
    await dialog.getByRole("textbox", { name: t("activity.transfers.resolve.txHash") }).fill("");
    await dialog.getByRole("textbox", { name: t("activity.transfers.resolve.amount") }).fill("");
    await settle.click();
    await expect(dialog.getByText(t("activity.transfers.resolve.txMissing"))).toBeVisible();
    await expect(dialog.getByText(t("activity.transfers.resolve.amountBad"))).toBeVisible();
  });

  await test.step("the listed deposit settles it: the row leaves the open list and no longer offers Resolve", async () => {
    await dialog
      .getByRole("list", { name: /^Seen on / })
      .getByRole("button")
      .click();
    await settle.click();
    await expect(page.getByText(t("activity.transfers.resolve.done"))).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("region", { name: t("activity.transfers.open") }).locator("[data-feed-row]")).toHaveCount(1);
    await expect(rowButton(page, "br_stuck")).toContainText(t("activity.transfers.state.SETTLED"));
    // Its details are still open, now without the way to settle it.
    await expect(row(page, "br_stuck").getByRole("button", { name: t("activity.transfers.resolve.action") })).toHaveCount(0);
  });

  await test.step("what it held no longer counts against the in-transit cap", async () => {
    await goToSettingsPage(page, "crossChain");
    const card = page.getByRole("region", { name: t("settings.crossChain.title") });
    const inTransit = `${t("settings.crossChain.usageInTransit")}: ${t("settings.crossChain.usageOf", { used: "$120.00", cap: "$500.00" })}`;
    await expect(card.getByRole("progressbar", { name: inTransit })).toBeVisible();
  });
});

test("resolve: a refund names the deposit on the source wallet; a loss credits nothing and asks for no transaction", async ({ page }) => {
  await page.goto("/activity?transfers=1");
  let dialog = await openResolve(page);

  await test.step("refunded: the deposit on the source wallet is offered and filled in", async () => {
    await dialog.getByRole("radio", { name: t("activity.transfers.resolve.refunded", { chain: "Ethereum" }) }).click();
    const seen = dialog.getByRole("list", { name: /^Seen on / }).getByRole("button");
    await expect(seen).toHaveCount(1);
    await expect(seen).toContainText("60 USDC");
    await expect(dialog.getByRole("textbox", { name: t("activity.transfers.resolve.amount") })).toHaveValue("60");
  });

  await test.step("lost: nothing to enter, a different button, and cancelling changes nothing", async () => {
    await dialog.getByRole("radio", { name: t("activity.transfers.resolve.lost") }).click();
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: t("activity.transfers.resolve.markLost") })).toBeVisible();
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(dialog).toBeHidden();
    await expect(rowButton(page, "br_stuck")).toContainText(t("activity.transfers.state.RECOVERY_REQUIRED"));
  });

  await test.step("marking it lost settles it", async () => {
    dialog = page.getByRole("dialog", { name: t("activity.transfers.resolve.title") });
    await page
      .locator("[data-feed-row=transfer-br_stuck] section")
      .getByRole("button", { name: t("activity.transfers.resolve.action") })
      .click();
    await dialog.getByRole("radio", { name: t("activity.transfers.resolve.lost") }).click();
    await dialog.getByRole("button", { name: t("activity.transfers.resolve.markLost") }).click();
    await expect(dialog).toBeHidden();
    await expect(rowButton(page, "br_stuck")).toContainText(t("activity.transfers.state.SETTLED"));
  });
});

test("resolve: opens from the keyboard and closes with Escape, focus going back to the button", async ({ page }) => {
  await page.goto("/activity?transfers=1");
  const details = await openRow(page, "br_stuck");
  const button = details.getByRole("button", { name: t("activity.transfers.resolve.action") });
  await button.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: t("activity.transfers.resolve.title") });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
});

test("strategy overview: its recent lane transfers, those that need a look first, and a way to settle from there", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  const region = dialog.getByRole("region", { name: t("strategies.lanes.transfers") });

  const rows = region.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(t("activity.transfers.state.RECOVERY_REQUIRED"));
  await expect(rows.nth(0)).toContainText("60 USDC");
  await expect(rows.nth(1)).toContainText(t("activity.transfers.state.BRIDGE_PENDING"));
  await expect(rows.nth(2)).toContainText(t("mode.paperTag"));
  // The owner's own bridge is not this strategy's transfer.
  await expect(region.getByText("250 USDC")).toHaveCount(0);

  await test.step("Resolve opens the same dialog", async () => {
    await rows
      .nth(0)
      .getByRole("button", { name: t("activity.transfers.resolve.action") })
      .click();
    await expect(page.getByRole("dialog", { name: t("activity.transfers.resolve.title") })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: t("activity.transfers.resolve.title") })).toBeHidden();
  });

  await test.step("the rest of them are one link away, already filtered to the strategy", async () => {
    await region.getByRole("link", { name: t("strategies.lanes.allTransfers") }).click();
    await expect(page).toHaveURL(/\/activity\?transfers=1&strategy=/);
    await expect(page.getByText(tPlural("activity.transfers.count", 4))).toBeVisible();
  });
});

test("strategy overview: a strategy on one chain lists no transfers", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Daily BNB DeFi", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Daily BNB DeFi" });
  await expect(
    dialog.getByRole("heading", { name: t("strategies.status.pot") }).or(dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") })),
  ).toBeVisible();
  await expect(dialog.getByRole("region", { name: t("strategies.lanes.transfers") })).toHaveCount(0);
});

test("settings: the live lane transfers' use of the two caps, counted the way the engine counts them", async ({ page }) => {
  await page.goto("/settings/cross-chain");
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  const inTransit = (used: string, cap: string) =>
    card.getByRole("progressbar", { name: `${t("settings.crossChain.usageInTransit")}: ${t("settings.crossChain.usageOf", { used, cap })}` });
  // $120 in flight and $60 stopped for the owner: both still hold money; the paper transfer and the delivered ones hold none.
  await expect(inTransit("$180.00", "$500.00")).toBeVisible();
  // What was made since 00:00 UTC depends on the hour the test runs at; the cap is the saved one.
  await expect(
    card.getByRole("progressbar", { name: new RegExp(`^${escapeRegExp(t("settings.crossChain.usageToday"))}: \\$[\\d,.]+ of \\$1,000\\.00$`) }),
  ).toBeVisible();

  await test.step("a saved cap is what the meter measures against", async () => {
    await card.locator("#cc-in-transit").fill("250");
    await card.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(page.getByText(t("settings.crossChain.saved"))).toBeVisible();
    await expect(inTransit("$180.00", "$250.00")).toBeVisible();
  });
});

test("?mock=empty: nothing moved yet, and no meters while moves are off", async ({ page }) => {
  await page.goto("/activity?transfers=1&mock=empty,lanes-off");
  await expect(page.getByText(t("activity.transfers.empty"))).toBeVisible();
  await expect(page.getByText(t("activity.transfers.emptyDesc"))).toBeVisible();

  await goToSettingsPage(page, "crossChain");
  await expect(page.getByRole("region", { name: t("settings.crossChain.title") })).toBeVisible();
  await expect(page.getByText(t("settings.crossChain.usage"), { exact: true })).toHaveCount(0);
});

test("?mock=error: the list says it could not load and tries again", async ({ page }) => {
  await page.goto("/activity?transfers=1&mock=error");
  const failure = page
    .getByRole("main")
    .getByRole("alert")
    .filter({ hasText: t("common.couldNotLoad") })
    .first();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(failure.getByRole("button", { name: t("common.tryAgain") })).toBeVisible();
});

test("transfers: the owner's own stopped transfer is continued after saying what moves and what happens next", async ({ page }) => {
  await page.goto("/activity?transfers=1&mock=manual-stuck");
  const details = await openRow(page, "br_manual");
  const action = t("activity.transfers.resume.action");
  await details.getByRole("button", { name: action, exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: t("activity.transfers.resume.title") });
  await expect(dialog).toContainText(route("Ethereum", "Solana"));
  await expect(dialog).toContainText("250 USDC");
  await expect(dialog).toContainText(t("activity.transfers.resume.next.deliver", { chain: "Solana" }));

  await dialog.getByRole("button", { name: action, exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t("activity.transfers.resume.done"))).toBeVisible();
  await expect(rowButton(page, "br_manual")).toContainText(t("activity.transfers.state.BRIDGE_PENDING"));
  await expect(row(page, "br_manual").getByRole("button", { name: action, exact: true })).toHaveCount(0);
});

test("transfers: a stopped lane transfer is settled, not continued", async ({ page }) => {
  await page.goto("/activity?transfers=1");
  const stuck = await openRow(page, "br_stuck");
  await expect(stuck.getByRole("button", { name: t("activity.transfers.resolve.action") })).toBeVisible();
  await expect(stuck.getByRole("button", { name: t("activity.transfers.resume.action"), exact: true })).toHaveCount(0);
});
