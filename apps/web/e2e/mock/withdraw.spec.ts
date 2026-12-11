import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's Ethereum data: two saved addresses and four other wallets, one of them the sender. Of the other wallets
// only those whose key the server holds may receive, the one a strategy uses first; the watch-only one is not offered.
const SAVED = ["Cold storage (Ledger)", "Exchange deposit"];
const OWN = ["Daily stocks and blue chips", "Spare address"];
// Main deposits holds 1.284 ETH; the mock charges 0.000042 ETH for a transfer and, like the engine on EVM, keeps three
// times that for it, so 1.283874 ETH can be sent.
const MAX_ETH = "1.283874";

async function openSend(page: Page, path = "/wallets") {
  await page.goto(path);
  const actions = page.getByRole("button", { name: t("wallets.card.actions", { label: "Main deposits" }) });
  await expect(actions).toBeVisible();
  // The window picks what to send from the wallet's balances when it opens: let them load first.
  await expect(page.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
  await actions.click();
  await page.getByRole("menuitem", { name: t("wallets.card.withdraw") }).click();
  return page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }) });
}

test("withdraw: the recipient is a saved address or one of your wallets, never a typed one", async ({ page }) => {
  const dialog = await openSend(page);

  await test.step("only saved addresses and own wallets on the same chain are offered, strategy wallets first", async () => {
    const own = dialog.getByRole("list", { name: t("wallets.transfer.ownWallets") }).getByRole("radio");
    const saved = dialog.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio");
    await expect(own).toHaveCount(OWN.length);
    await expect(saved).toHaveCount(SAVED.length);
    for (const [i, label] of OWN.entries()) await expect(own.nth(i)).toContainText(label);
    for (const label of SAVED) await expect(saved.filter({ hasText: label })).toHaveCount(1);
    // The strategy wallet names its strategy and shows what it holds.
    await expect(own.first()).toContainText("· Daily stocks and blue chips");
    await expect(own.first()).toContainText("$");
    // Not the sender itself, not a watch-only wallet, nothing from another chain, and no box to type an address into.
    const to = dialog.getByRole("radiogroup", { name: t("wallets.transfer.to") }).getByRole("radio");
    await expect(to.filter({ hasText: "Main deposits" })).toHaveCount(0);
    await expect(to.filter({ hasText: "Cold storage (watch)" })).toHaveCount(0);
    await expect(to.filter({ hasText: "BNB hardware wallet" })).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: t("wallets.transfer.review") })).toBeDisabled();
    await expect(dialog.getByRole("radio", { name: new RegExp(`^${t("wallets.transfer.allTokens", { count: 2 }).replace(/[()]/g, "\\$&")}`) })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  await test.step("sending to one of your wallets goes through, and the dialog follows it until it is confirmed", async () => {
    await dialog.getByRole("radio", { name: /^Spare address/ }).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.review") }).click();
    await expect(dialog).toContainText(`Spare address · ${t("wallets.transfer.yourWallet")}`);
    await expect(dialog).toContainText(t("wallets.withdraw.paper"));
    await dialog.getByRole("button", { name: t("wallets.transfer.confirm") }).click();
    const progress = dialog.getByRole("list", { name: t("wallets.transfer.progress") });
    await expect(progress).toHaveCount(2); // one per token
    for (const one of await progress.all()) {
      await expect(one.locator('[aria-current="step"]')).toHaveText(t("wallets.transfer.confirmedStep"));
    }
    await expect(dialog).toContainText(t("wallets.withdraw.noFundsMoved"));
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

test("withdraw: Max takes the network fee off the chain's coin, and the chips split what can be sent", async ({ page }) => {
  const dialog = await openSend(page);
  await dialog.getByRole("radio", { name: /^ETH/ }).click();
  const amount = dialog.getByRole("textbox", { name: t("wallets.withdraw.amount") });
  await expect(dialog).toContainText(t("wallets.transfer.balance", { amount: "1.284", symbol: "ETH" }));

  await test.step("the chips are shares of what can be sent", async () => {
    await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 50 }) }).click();
    await expect(amount).toHaveValue("0.641937");
    await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
    await expect(amount).toHaveValue("0.3209685");
  });

  await test.step("Max is the balance less the fee, and says so", async () => {
    const max = dialog.getByRole("button", { name: t("wallets.transfer.maxLabel") });
    await max.click();
    await expect(amount).toHaveValue(MAX_ETH);
    await expect(max).toHaveAttribute("aria-pressed", "true");
    await expect(dialog).toContainText(t("wallets.transfer.maxNote", { amount: MAX_ETH, symbol: "ETH", fee: "0.000042" }));
    // Typing takes over from the chip.
    await amount.fill("0.5");
    await expect(max).toHaveAttribute("aria-pressed", "false");
    await expect(dialog).not.toContainText(t("wallets.transfer.maxNote", { amount: MAX_ETH, symbol: "ETH", fee: "0.000042" }));
  });

  await test.step("the review shows from, to, what arrives and the fee; the whole balance arrives less the fee", async () => {
    await amount.fill("1.284");
    await dialog.getByRole("radio", { name: /^Cold storage \(Ledger\)/ }).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.review") }).click();
    const facts = dialog.getByRole("definition");
    await expect(facts.nth(0)).toContainText("Main deposits");
    await expect(facts.nth(1)).toContainText("Cold storage (Ledger)");
    await expect(facts.nth(2)).toContainText(`${MAX_ETH} ETH`);
    await expect(facts.nth(3)).toContainText(t("wallets.transfer.feeValue", { fee: "0.000042", symbol: "ETH" }));
    await expect(dialog).toContainText(t("wallets.transfer.minusFee", { amount: MAX_ETH, symbol: "ETH" }));
  });

  await test.step("after sending, the dialog shows the amount sent and its progress", async () => {
    await dialog.getByRole("button", { name: t("wallets.transfer.confirm") }).click();
    await expect(dialog).toContainText(`${MAX_ETH} ETH`);
    await expect(dialog).toContainText(t("wallets.transfer.sentMinusFee"));
    await expect(dialog.getByRole("list", { name: t("wallets.transfer.progress") }).locator('[aria-current="step"]')).toHaveText(
      t("wallets.transfer.confirmedStep"),
    );
  });
});

test("withdraw: in live mode the review says once, calmly, that it moves real funds", async ({ page }) => {
  const dialog = await openSend(page, "/wallets?mock=live");
  await dialog.getByRole("radio", { name: /^ETH/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.chipLabel", { pct: 25 }) }).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.review") }).click();
  await expect(dialog).toContainText(t("wallets.transfer.live"));
  await expect(dialog).not.toContainText(t("wallets.withdraw.paper"));
});
