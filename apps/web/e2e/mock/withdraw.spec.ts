import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// The dev mock's Ethereum data: two saved addresses and five other wallets, one of them the sender (one more is the strategy across chains). Of the other wallets
// only those whose key the server holds may receive, the one a strategy uses first; the watch-only one is not offered.
const SAVED = ["Cold storage (Ledger)", "Exchange deposit"];
const OWN = ["Daily stocks and blue chips", "Gold and Visa across chains", "Spare address"];
// Main deposits holds 1.284 ETH; the mock charges 0.000042 ETH for a transfer and, like the engine on EVM, keeps three
// times that (0.000126) for it; 0.002168 ETH is a strategy's pot, so 1.281706 ETH is free beside the fee and is what Max offers
// (ADR 0006: a withdrawal takes only the free balance, and the coin's own fee comes out of it).
const FREE_ETH = "1.281706";
// Beside its two tokens: each of their transfers is queued first and keeps 0.000312 ETH for its own fee.
const FREE_ETH_BESIDE_TOKENS = "1.281082";
const SOMEONE = "0x1111111111111111111111111111111111111111";
const MAIN_ADDRESS = "0x8c3F2a6B9D41e07a5E2cF0b17d9A4E63b5f1A2d7";

async function openSend(page: Page, path = "/wallets") {
  await page.goto(path);
  const send = page.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }), exact: true });
  await expect(send).toBeVisible();
  // The window picks what to send from the wallet's balances when it opens: let them load first.
  await expect(page.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
  await send.click();
  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }) });
  await expect(dialog.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
  return dialog;
}

const mode = (dialog: Locator, key: "Single" | "Multiple" | "All") => dialog.getByRole("radio", { name: t(`wallets.transfer.mode${key}`), exact: true });
const next = (dialog: Locator) => dialog.getByRole("button", { name: t("wallets.transfer.next"), exact: true });
const review = (dialog: Locator) => dialog.getByRole("button", { name: t("wallets.transfer.review"), exact: true });
const holdButton = (dialog: Locator) => dialog.getByRole("button", { name: /^Hold to (send|simulate)$/ });
/** Presses and holds the confirm button until it fills, as the owner does. */
async function holdToSend(page: Page, dialog: Locator) {
  const button = holdButton(dialog);
  await expect(button).toBeEnabled();
  const box = await button.boundingBox();
  if (!box) throw new Error("the hold button is not on screen");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1900);
  await page.mouse.up();
}
const progressRows = (dialog: Locator) => dialog.getByRole("list", { name: t("wallets.transfer.progress") }).getByRole("listitem");
// The current step's name (beside its segment of the progress line).
const step = (dialog: Locator) =>
  dialog
    .getByRole("list", { name: t("wallets.transfer.stepsLabel") })
    .locator('[aria-current="step"] > span')
    .last();
const amountOf = (dialog: Locator, symbol: string) => dialog.getByRole("textbox", { name: t("wallets.transfer.amountOf", { symbol }) });

test("withdraw: the recipient is picked from saved addresses and your wallets, never chosen for you", async ({ page }) => {
  const dialog = await openSend(page);

  await test.step("What starts with nothing chosen; All lines up every token and lets the owner go on", async () => {
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepAmount"));
    await expect(next(dialog)).toBeDisabled();
    await expect(dialog).toContainText(t("wallets.transfer.pickAsset"));
    const assets = dialog.getByRole("radiogroup", { name: t("wallets.transfer.what") }).getByRole("radio");
    // The tokens the wallet holds, as compact choices.
    await expect(assets).toHaveCount(3);
    await mode(dialog, "All").click();
    await expect(dialog).toContainText(t("wallets.transfer.allNote", { symbol: "ETH" }));
    await expect(next(dialog)).toBeEnabled();
    await next(dialog).click();
  });

  await test.step("only saved addresses and own wallets on the same chain are offered, strategy wallets first, none picked", async () => {
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepRecipient"));
    const own = dialog.getByRole("list", { name: t("wallets.transfer.ownWallets") }).getByRole("radio");
    const saved = dialog.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio");
    await expect(own).toHaveCount(OWN.length);
    await expect(saved).toHaveCount(SAVED.length);
    for (const [i, label] of OWN.entries()) await expect(own.nth(i)).toContainText(label);
    for (const label of SAVED) await expect(saved.filter({ hasText: label })).toHaveCount(1);
    // The strategy wallet names its strategy and shows what it holds.
    await expect(own.first()).toContainText("· Daily stocks and blue chips");
    await expect(own.first()).toContainText("$");
    // Not the sender itself, not a watch-only wallet, nothing from another chain, and no box to type an address into until asked.
    const to = dialog.getByRole("radiogroup", { name: t("wallets.transfer.to") }).getByRole("radio");
    await expect(to.filter({ hasText: "Main deposits" })).toHaveCount(0);
    await expect(to.filter({ hasText: "Cold storage (watch)" })).toHaveCount(0);
    await expect(to.filter({ hasText: "BNB hardware wallet" })).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    // Nothing is picked for the owner.
    expect(await to.evaluateAll((els) => els.every((el) => el.getAttribute("aria-checked") === "false"))).toBe(true);
    await expect(review(dialog)).toBeDisabled();
  });

  await test.step("sending to one of your wallets goes through, and the dialog follows it until it is confirmed", async () => {
    await dialog.getByRole("radio", { name: /^Spare address/ }).click();
    await review(dialog).click();
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
    await expect(dialog).toContainText("Spare address");
    await expect(dialog).toContainText(t("wallets.transfer.yourWallet"));
    // Paper mode is said beside the title and on the button.
    await expect(dialog.locator("[data-mode=paper]")).toContainText(t("modeIndicator.simulation"));
    await expect(holdButton(dialog)).toHaveText(t("hold.toSimulate"));
    await holdToSend(page, dialog);
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepResult"));
    const rows = progressRows(dialog);
    await expect(rows).toHaveCount(2); // one per token
    for (const one of await rows.all()) await expect(one).toContainText(t("wallets.transfer.phase.confirmed"));
    await expect(dialog).toContainText(t("wallets.transfer.outcome.simulatedTitle"));
    await expect(dialog).toContainText(t("wallets.withdraw.noFundsMoved"));
    // The window can be closed any time; Activity shows what goes on.
    await expect(dialog.getByRole("link", { name: t("wallets.transfer.openActivity") })).toHaveAttribute("href", "/activity?type=withdraw");
    await dialog.getByRole("button", { name: t("common.done") }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("the API refuses any other address", async () => {
    const answer = await page.evaluate(async () => {
      const res = await fetch("/api/withdraw", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ walletId: "w_eth1", asset: "native", amount: "1", to: "0x000000000000000000000000000000000000dEaD", confirm: true }),
      });
      return { status: res.status, body: (await res.json()) as { error?: string } };
    });
    expect(answer).toMatchObject({ status: 400, body: { error: "not_in_address_book" } });
  });
});

test("withdraw: Max is what is free, and the chips split it", async ({ page }) => {
  const dialog = await openSend(page);
  await dialog.getByRole("radio", { name: /^ETH/ }).click();
  const amount = amountOf(dialog, "ETH");
  await expect(dialog).toContainText(t("wallets.transfer.freeOf", { free: FREE_ETH, amount: "1.284" }));
  await expect(dialog).toContainText(t("wallets.transfer.rowEnter"));

  await test.step("the chips are shares of what can be sent, and the fee is estimated", async () => {
    await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 50 }) }).click();
    await expect(amount).toHaveValue("0.640853");
    await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
    await expect(amount).toHaveValue("0.3204265");
    await expect(dialog).toContainText(t("wallets.transfer.feeOf", { fee: "0.000042", symbol: "ETH" }));
    await expect(dialog).toContainText(t("wallets.transfer.rowReady"));
  });

  await test.step("Max is what is free beside the fee (a strategy's pot stays)", async () => {
    const max = dialog.getByRole("button", { name: t("wallets.transfer.maxLabel") });
    await max.click();
    await expect(amount).toHaveValue(FREE_ETH);
    await expect(max).toHaveAttribute("aria-pressed", "true");
    // The fee note is for a Max the fee limits; here the strategy's pot does.
    await expect(dialog).not.toContainText(t("wallets.transfer.maxNote", { amount: FREE_ETH, symbol: "ETH", fee: "0.000042" }));
    // Typing takes over from the chip.
    await amount.fill("0.5");
    await expect(max).toHaveAttribute("aria-pressed", "false");
  });

  await test.step("an amount that cannot be sent says why and holds the step", async () => {
    await amount.fill("2");
    await expect(dialog).toContainText(t("wallets.transfer.rowAbove"));
    await expect(next(dialog)).toBeDisabled();
    // The strategy's money: a paper withdrawal can't take it.
    await amount.fill("1.284");
    await expect(dialog).toContainText(t("wallets.transfer.rowNotFree"));
    await expect(next(dialog)).toBeDisabled();
    await amount.fill("abc");
    await expect(dialog).toContainText(t("wallets.transfer.rowInvalid"));
    await expect(next(dialog)).toBeDisabled();
  });

  await test.step("the review shows the amount first, then from, to, network and fee; transactions and what stays on request", async () => {
    await amount.fill(FREE_ETH);
    await next(dialog).click();
    await dialog.getByRole("radio", { name: /^Cold storage \(Ledger\)/ }).click();
    await review(dialog).click();
    await expect(dialog).toContainText(`${FREE_ETH} ETH`);
    const facts = dialog.getByRole("definition");
    await expect(facts.nth(0)).toContainText("Main deposits");
    await expect(facts.nth(1)).toContainText("Cold storage (Ledger)");
    // The whole address, never shortened, for a character-by-character check.
    await expect(facts.nth(1)).toContainText("0x5ad3b8e1");
    await expect(facts.nth(2)).toContainText("Ethereum");
    await expect(facts.nth(3)).toContainText(t("wallets.transfer.feeValue", { fee: "0.000042", symbol: "ETH" }));
    await dialog.getByText(t("wallets.transfer.moreDetails")).click();
    await expect(dialog).toContainText(tPlural("wallets.transfer.transactionsCount", 1));
    // The tokens stay, and the coin keeps what the fee reserve leaves.
    await expect(dialog.getByRole("listitem").filter({ hasText: "LINK" })).toHaveCount(1);
    await expect(dialog.getByRole("listitem").filter({ hasText: "USDC" })).toHaveCount(1);
  });

  await test.step("after sending, the dialog shows the amount sent and its status", async () => {
    await holdToSend(page, dialog);
    await expect(dialog).toContainText(`${FREE_ETH} ETH`);
    await expect(progressRows(dialog)).toContainText(t("wallets.transfer.phase.confirmed"));
  });
});

test("withdraw: several tokens, each with its own amount, with Select all and Deselect all", async ({ page }) => {
  const dialog = await openSend(page);
  await mode(dialog, "Multiple").click();
  const rows = dialog.getByRole("checkbox");
  await expect(rows).toHaveCount(3);

  await test.step("Select all picks every token at its most; Deselect all clears them", async () => {
    await dialog.getByRole("button", { name: t("wallets.transfer.selectAll") }).click();
    for (const row of await rows.all()) await expect(row).toHaveAttribute("aria-checked", "true");
    await expect(amountOf(dialog, "LINK")).toHaveValue("412.6");
    await expect(amountOf(dialog, "ETH")).toHaveValue(FREE_ETH_BESIDE_TOKENS);
    await dialog.getByRole("button", { name: t("wallets.transfer.deselectAll") }).click();
    for (const row of await rows.all()) await expect(row).toHaveAttribute("aria-checked", "false");
    await expect(next(dialog)).toBeDisabled();
  });

  await test.step("each picked token has an amount, a value, a fee estimate and a status", async () => {
    await dialog.getByRole("checkbox", { name: /^LINK/ }).click();
    await dialog.getByRole("checkbox", { name: /^USDC/ }).click();
    await amountOf(dialog, "LINK").fill("100");
    await dialog
      .getByRole("group", { name: "USDC" })
      .getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 50 }) })
      .click();
    await expect(amountOf(dialog, "USDC")).toHaveValue("925.2");
    await expect(dialog.getByText(t("wallets.transfer.rowReady"))).toHaveCount(2);
    await expect(dialog.getByText(t("wallets.transfer.feeOf", { fee: "0.00011", symbol: "ETH" }))).toHaveCount(2);
    await expect(dialog).toContainText("≈ $");
  });

  await test.step("one amount too large holds the step until it is fixed", async () => {
    await amountOf(dialog, "LINK").fill("9999");
    await expect(dialog.getByText(t("wallets.transfer.rowAbove"))).toBeVisible();
    await expect(next(dialog)).toBeDisabled();
    await amountOf(dialog, "LINK").fill("100");
    await expect(next(dialog)).toBeEnabled();
  });

  await test.step("the review lists each token and counts a transaction for each", async () => {
    await next(dialog).click();
    await dialog.getByRole("radio", { name: /^Spare address/ }).click();
    await review(dialog).click();
    await expect(dialog).toContainText(tPlural("wallets.transfer.assetsCount", 2));
    const facts = dialog.getByRole("definition");
    await expect(facts.nth(0)).toContainText("100 LINK");
    await expect(facts.nth(0)).toContainText("925.2 USDC");
    await dialog.getByText(t("wallets.transfer.moreDetails")).click();
    await expect(dialog).toContainText(tPlural("wallets.transfer.transactionsCount", 2));
    await expect(dialog).toContainText("312.6 LINK");
  });
});

test("withdraw: several assets are queued without waiting for the wallet to be read again", async ({ page }) => {
  const dialog = await openSend(page);
  await mode(dialog, "All").click();
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await review(dialog).click();
  await expect(holdButton(dialog)).toBeEnabled();
  // From the first transfer on the node is slow: a balance read never ends, and every read is written down.
  await page.evaluate(() => {
    const send = window.fetch;
    const seen: string[] = [];
    Object.assign(window, { seenAfterSend: seen });
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const posts = seen.filter((s) => s.startsWith("POST")).length;
      if (init?.method === "POST" || posts > 0) seen.push(`${init?.method ?? "GET"} ${url}`);
      return posts > 0 && url.includes("/balances") ? new Promise<Response>(() => {}) : send(input, init);
    };
  });
  await holdToSend(page, dialog);
  await expect(progressRows(dialog)).toHaveCount(2);
  await expect(progressRows(dialog).filter({ hasText: t("wallets.transfer.phase.confirmed") })).toHaveCount(2);
  const seen = await page.evaluate(() => (window as unknown as { seenAfterSend: string[] }).seenAfterSend);
  expect(seen.filter((s) => s.startsWith("POST") && s.includes("/withdraw"))).toHaveLength(2);
  expect(seen.filter((s) => /withdraw-estimate|residuals/.test(s))).toEqual([]);
});

test("withdraw: in live mode the confirmation says once, calmly, that it moves real funds", async ({ page }) => {
  const dialog = await openSend(page, "/wallets?mock=live");
  await dialog.getByRole("radio", { name: /^ETH/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
  await expect(dialog).not.toContainText(t("wallets.transfer.irreversible"));
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await review(dialog).click();
  await expect(dialog.locator("[data-mode=live]")).toContainText(t("modeIndicator.realFunds"));
  await expect(dialog).toContainText(t("wallets.transfer.irreversible"));
  await expect(holdButton(dialog)).toHaveText(t("hold.toSend"));
  await expect(dialog.locator("[data-mode=paper]")).toHaveCount(0);
});

test("withdraw: strategies' money is taken only after an explicit choice and the master password (live)", async ({ page }) => {
  const dialog = await openSend(page, "/wallets?mock=live");
  await dialog.getByRole("radio", { name: /^ETH/ }).click();
  const amount = amountOf(dialog, "ETH");
  await amount.fill("1.283");
  await expect(dialog).toContainText(t("wallets.transfer.rowCommitted"));
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await review(dialog).click();
  await expect(dialog).toContainText(t("wallets.transfer.committedTitle"));
  await expect(dialog).toContainText("0.001294 ETH");
  await expect(holdButton(dialog)).toBeDisabled();
  await dialog.getByRole("button", { name: t("wallets.transfer.committedTake") }).click();
  await expect(holdButton(dialog)).toBeDisabled();
  await dialog.getByLabel(t("convert.masterPassword"), { exact: true }).fill("correct horse");
  await holdToSend(page, dialog);
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepResult"));
});

test("withdraw: sending needs a full hold; a short press, a single Enter or letting go early sends nothing", async ({ page }) => {
  const dialog = await openSend(page, "/wallets?mock=live");
  await dialog.getByRole("radio", { name: /^USDC/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await review(dialog).click();
  await expect(holdButton(dialog)).toBeEnabled();
  // Found by its place, not its name: the name changes while it is held.
  const button = dialog.locator("[data-slot=hold-to-confirm]");

  await test.step("a click and a single key press do nothing", async () => {
    await button.click();
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await page.waitForTimeout(400);
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
  });

  await test.step("letting go early drops the hold", async () => {
    const box = await button.boundingBox();
    if (!box) throw new Error("no hold button");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(button).toHaveText(t("hold.confirming"));
    await page.waitForTimeout(600);
    await page.mouse.up();
    await expect(button).toHaveText(t("hold.toSend"));
    await page.waitForTimeout(1500);
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
  });

  await test.step("holding Space until the button fills sends", async () => {
    await button.focus();
    await page.keyboard.down(" ");
    await page.waitForTimeout(1900);
    await page.keyboard.up(" ");
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepResult"));
  });
});

test("withdraw: Change on the From line opens the choice of wallet", async ({ page }) => {
  await (await openSend(page)).getByRole("button", { name: t("wallets.transfer.fromChange") }).click();
  // The window is renamed while the wallet is being chosen.
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName(t("wallets.transfer.button"));
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepFrom"));
  await expect(dialog.getByRole("radiogroup", { name: t("wallets.transfer.fromTitle") }).getByRole("radio")).toHaveCount(4);
});

test("withdraw: whoever can't hold may press twice instead", async ({ page }) => {
  const dialog = await openSend(page);
  await dialog.getByRole("radio", { name: /^USDC/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await review(dialog).click();
  await dialog.getByRole("button", { name: t("hold.usePress") }).click();
  const press = dialog.getByRole("button", { name: t("hold.pressToSend") });
  // A double click is not two decisions.
  await press.dblclick();
  await page.waitForTimeout(700);
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
  await expect(dialog.getByRole("button", { name: t("hold.pressAgain") })).toBeVisible();
  await page.waitForTimeout(600);
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
  await dialog.getByRole("button", { name: t("hold.pressAgain") }).click();
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepResult"));
});

test("withdraw: another address is checked, pasted, and confirmed with the master password", async ({ page, context, consoleGuard }) => {
  // The mock answers a wrong master password like the server does; the browser logs that 401.
  consoleGuard.allow(/401/);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const dialog = await openSend(page);
  await dialog.getByRole("radio", { name: /^USDC/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
  await next(dialog).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.anotherAddress") }).click();
  const field = dialog.getByRole("textbox", { name: t("wallets.transfer.addressLabel", { chain: "Ethereum" }) });

  await test.step("an address that is not one, or is the sending wallet itself, is refused on the spot", async () => {
    await field.fill("not-an-address");
    await expect(dialog.getByRole("alert")).toContainText(t("wallets.transfer.badAddress", { chain: "Ethereum" }));
    await expect(review(dialog)).toBeDisabled();
    await field.fill(MAIN_ADDRESS);
    await expect(dialog.getByRole("alert")).toContainText(t("wallets.transfer.selfAddress"));
    await expect(review(dialog)).toBeDisabled();
    // One letter's case flipped breaks the EIP-55 checksum: refused, never corrected.
    await field.fill("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD");
    await expect(dialog.getByRole("alert")).toContainText(t("addressCheck.checksumBad"));
    await expect(review(dialog)).toBeDisabled();
    await field.fill("So11111111111111111111111111111111111111112");
    await expect(dialog.getByRole("alert")).toContainText(t("wallets.transfer.otherNetwork", { family: "Solana", chain: "Ethereum" }));
    await expect(review(dialog)).toBeDisabled();
  });

  await test.step("a payment link gives up its address as it is, and says when it names another network", async () => {
    const good = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
    await page.evaluate((text) => navigator.clipboard.writeText(text), `ethereum:${good}@56?value=1`);
    await dialog.getByRole("button", { name: t("wallets.transfer.pasteAria") }).click();
    await expect(field).toHaveValue(good);
    await expect(dialog).toContainText(t("wallets.transfer.linkOtherNetwork", { id: 56 }));
    await expect(dialog).toContainText(t("wallets.transfer.validNew", { chain: "Ethereum" }));
    await field.fill(good.toLowerCase());
    await expect(dialog).not.toContainText(t("wallets.transfer.linkOtherNetwork", { id: 56 }));
    await expect(dialog).toContainText(t("wallets.transfer.noChecksum"));
  });

  await test.step("an address can be pasted from the clipboard", async () => {
    await page.evaluate((text) => navigator.clipboard.writeText(`  ${text}\n`), SOMEONE);
    await dialog.getByRole("button", { name: t("wallets.transfer.pasteAria") }).click();
    await expect(field).toHaveValue(SOMEONE);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await review(dialog).click();
    await expect(dialog.getByRole("definition").nth(1)).toContainText(SOMEONE);
    await expect(dialog).toContainText(t("wallets.transfer.newTag"));
  });

  await test.step("a new address needs the master password; Enter in it never sends; a wrong one is refused and the owner stays on Review", async () => {
    await expect(holdButton(dialog)).toBeDisabled();
    const password = dialog.getByLabel(t("wallets.transfer.masterPassword"));
    await password.fill("wrong");
    await password.press("Enter");
    await page.waitForTimeout(300);
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
    await holdToSend(page, dialog);
    await expect(dialog.getByRole("alert")).toContainText("not correct");
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
    await password.fill("correct horse battery staple");
    await holdToSend(page, dialog);
    await expect(step(dialog)).toHaveText(t("wallets.transfer.stepResult"));
    await expect(progressRows(dialog)).toContainText(t("wallets.transfer.phase.confirmed"));
  });
});

test("withdraw: scanning a QR code is offered only where the browser can read one", async ({ page }) => {
  async function toNewAddress(): Promise<Locator> {
    const dialog = await openSend(page);
    await dialog.getByRole("radio", { name: /^USDC/ }).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 50 }) }).click();
    await next(dialog).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.anotherAddress") }).click();
    await expect(dialog.getByRole("button", { name: t("wallets.transfer.paste") })).toBeVisible();
    return dialog;
  }
  const scan = (dialog: Locator) => dialog.getByRole("button", { name: t("wallets.transfer.scan") });

  await page.addInitScript(() => {
    delete (window as { BarcodeDetector?: unknown }).BarcodeDetector;
  });
  await expect(scan(await toNewAddress())).toHaveCount(0);

  await page.addInitScript(() => {
    (window as { BarcodeDetector?: unknown }).BarcodeDetector = class {
      static getSupportedFormats = async () => ["qr_code"];
      detect = async () => [];
    };
  });
  await expect(scan(await toNewAddress())).toBeVisible();
});

test("withdraw: sending from a saved address's button starts with From, where another wallet can be picked", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.send.sendAria", { from: "Main deposits", to: "Cold storage (Ledger)", chain: "Ethereum" }) }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName(t("wallets.transfer.button"));
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepFrom"));
  const sources = dialog.getByRole("radiogroup", { name: t("wallets.transfer.fromTitle") }).getByRole("radio");
  await expect(sources).toHaveCount(4);
  await expect(sources.filter({ hasText: "Main deposits" })).toHaveAttribute("aria-checked", "true");

  await sources.filter({ hasText: "Spare address" }).click();
  await next(dialog).click();
  await expect(dialog).toHaveAccessibleName(t("wallets.transfer.title", { label: "Spare address" }));
  // It holds only USDC: no token to choose, the amount is all there is.
  await expect(dialog.getByRole("radiogroup", { name: t("wallets.transfer.what") })).toHaveCount(0);
  await dialog.getByRole("button", { name: t("wallets.transfer.maxLabel") }).click();
  await next(dialog).click();
  // The saved address the owner pressed Send on is the recipient they chose: no Recipient step, straight to Review.
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepReview"));
  await expect(dialog.getByRole("definition").nth(1)).toContainText("Cold storage (Ledger)");
  // Changing it is one press away, and it stays picked there.
  await dialog.getByRole("button", { name: t("wallets.transfer.change") }).click();
  await expect(step(dialog)).toHaveText(t("wallets.transfer.stepRecipient"));
  await expect(dialog.getByRole("radio", { name: /^Cold storage \(Ledger\)/ })).toHaveAttribute("aria-checked", "true");
});

test("withdraw: a token the recipient's strategy doesn't buy with is said before sending, and can still be sent", async ({ page }) => {
  const dialog = await openSend(page);
  const warning = (symbols: string) => dialog.getByText(t("wallets.transfer.notBought", { symbols }));

  // The strategy there takes stablecoins and buys LINK itself.
  await dialog.getByRole("radio", { name: /^LINK/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.maxLabel") }).click();
  await next(dialog).click();
  await dialog.getByRole("radio", { name: /^Daily stocks and blue chips/ }).click();
  await review(dialog).click();
  await expect(warning("LINK")).toBeVisible();
  await expect(holdButton(dialog)).toBeEnabled();

  await test.step("a wallet no strategy uses has nothing to say", async () => {
    await dialog.getByRole("button", { name: t("wallets.transfer.change") }).click();
    await dialog.getByRole("radio", { name: /^Spare address/ }).click();
    await review(dialog).click();
    await expect(holdButton(dialog)).toBeEnabled();
    await expect(warning("LINK")).toHaveCount(0);
  });
});

test("withdraw: asset tiles follow keyboard selection and show the free balance after fees", async ({ page }) => {
  const dialog = await openSend(page);
  const assets = dialog.getByRole("radiogroup", { name: t("wallets.transfer.what") });
  const link = assets.getByRole("radio", { name: /^LINK/ });
  await link.click();
  await expect(link).toBeChecked();
  await link.press("ArrowRight");
  await expect(assets.getByRole("radio", { name: /^USDC/ })).toBeChecked();
  await expect(amountOf(dialog, "USDC")).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  const eth = assets.getByRole("radio", { name: /^ETH/ });
  await eth.click();
  await expect(eth).toHaveAccessibleName(new RegExp(FREE_ETH));
  await expect(next(dialog)).toBeDisabled();
  expect(await assets.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
