import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's Ethereum data: two saved addresses and four wallets, one of them the sender.
const SAVED = ["Cold storage (Ledger)", "Exchange deposit"];
const OWN = ["Cold storage (watch)", "Daily stocks and blue chips", "Spare address"];

test("withdraw: the recipient is a saved address or one of your wallets, never a typed one", async ({ page }) => {
  await page.goto("/wallets");
  const actions = page.getByRole("button", { name: t("wallets.card.actions", { label: "Main deposits" }) });
  await expect(actions).toBeVisible();
  // The window picks what to send from the wallet's balances when it opens: let them load first.
  await expect(page.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
  await actions.click();
  await page.getByRole("menuitem", { name: t("wallets.card.withdraw") }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }) });

  await test.step("only saved addresses and own wallets on the same chain are offered", async () => {
    const to = dialog.getByRole("radiogroup", { name: t("wallets.transfer.to") }).getByRole("radio");
    await expect(to).toHaveCount(SAVED.length + OWN.length);
    for (const label of SAVED) await expect(to.filter({ hasText: label })).toContainText(t("wallets.transfer.saved"));
    for (const label of OWN) await expect(to.filter({ hasText: label })).toContainText(t("wallets.transfer.yourWallet"));
    // Not the sender itself, nothing from another chain, and no box to type an address into.
    await expect(to.filter({ hasText: "Main deposits" })).toHaveCount(0);
    await expect(to.filter({ hasText: "BNB hardware wallet" })).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: t("wallets.transfer.review") })).toBeDisabled();
    await expect(dialog.getByRole("radio", { name: new RegExp(`^${t("wallets.transfer.allTokens", { count: 2 }).replace(/[()]/g, "\\$&")}`) })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  await test.step("sending to one of your wallets goes through", async () => {
    await dialog.getByRole("radio", { name: /^Spare address/ }).click();
    await dialog.getByRole("button", { name: t("wallets.transfer.review") }).click();
    await expect(dialog).toContainText(`Spare address · ${t("wallets.transfer.yourWallet")}`);
    await expect(dialog).toContainText(t("wallets.withdraw.paper"));
    await dialog.getByRole("button", { name: t("wallets.transfer.confirm") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("wallets.withdraw.noFundsMoved"))).toBeVisible();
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
