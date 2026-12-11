import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";
import { MOCK_WALLET, words } from "../support/mock.ts";
import { installWallet } from "../support/wallet.ts";

test("first run: setup code, master password, recovery phrase, then Home", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  // No owner yet, no vault, no recovery phrase.
  await page.goto("/?mock=setup,vault-new,noseed");

  await test.step("sign in with the setup code", async () => {
    await expect(page.getByRole("heading", { name: t("auth.signIn.setupTitle") })).toBeVisible();
    const wallet = page.getByRole("button", { name: MOCK_WALLET.name });
    // The wallet stays disabled until there is a code to send with the signature.
    await expect(wallet).toBeDisabled();
    await page.getByRole("textbox", { name: t("auth.signIn.setupCode") }).fill("1A2B-3C4D-5E6F");
    await wallet.click();
  });

  await test.step("master password: strength, length and confirmation are checked", async () => {
    await expect(page.getByRole("heading", { name: t("auth.vault.createTitle") })).toBeVisible();
    const password = page.getByLabel(t("auth.vault.masterPassword"), { exact: true });
    const confirm = page.getByLabel(t("auth.password.confirm"));

    await password.fill("short");
    await expect(page.getByText(t("auth.password.weak"), { exact: true })).toBeVisible();
    await confirm.focus();
    await expect(page.getByText(t("auth.password.tooShort", { min: 12 }))).toBeVisible();

    await password.fill("Correct-Horse-Battery-9");
    await expect(page.getByText(t("auth.password.strong"), { exact: true })).toBeVisible();
    await expect(page.getByText(t("auth.password.tooShort", { min: 12 }))).toBeHidden();

    await confirm.fill("Correct-Horse-Battery-8");
    await confirm.blur();
    await expect(page.getByText(t("auth.password.mismatch"))).toBeVisible();
    // Continue without the acknowledgement does not create the vault.
    await page.getByRole("button", { name: t("common.continue") }).click();
    await expect(page.getByRole("heading", { name: t("auth.vault.createTitle") })).toBeVisible();

    await confirm.fill("Correct-Horse-Battery-9");
    await expect(page.getByText(t("auth.password.mismatch"))).toBeHidden();
    await page.getByRole("checkbox", { name: t("auth.vault.noRecovery") }).check();
    await page.getByRole("button", { name: t("common.continue") }).click();
  });

  await test.step("recovery phrase: write it down, then prove it", async () => {
    await expect(page.getByRole("heading", { name: t("auth.setup.phraseTitle") })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(t("auth.setup.createPhrase")) }).click();
    await page.getByRole("button", { name: t("wallets.security.seed.submitCreate") }).click();
    const phrase = await words(page);
    expect(phrase).toHaveLength(24);
    await page.getByRole("button", { name: t("wallets.security.seed.written") }).click();

    // Three positions are asked, at random: read which from the labels ("Word 7").
    const labels = page.getByText(new RegExp(`^${tPattern("wallets.security.seed.word").source}$`));
    await expect(labels).toHaveCount(3);
    const positions = (await labels.allInnerTexts()).map((label) => Number(/\d+/.exec(label)?.[0]));
    const word = (n: number) => page.getByLabel(t("wallets.security.seed.word", { n }), { exact: true });
    const confirm = page.getByRole("button", { name: t("wallets.security.seed.confirm") });
    await expect(confirm).toBeDisabled();
    for (const n of positions) await word(n).fill(phrase[n - 1]!);
    // One wrong word is refused.
    const [first] = positions as [number];
    await word(first).fill("wrong");
    await confirm.click();
    await expect(page.getByText(t("wallets.security.seed.mismatch"))).toBeVisible();
    await word(first).fill(phrase[first - 1]!);
    await confirm.click();
  });

  await test.step("destinations are optional; the last step leads Home", async () => {
    await expect(page.getByRole("heading", { name: t("auth.setup.destinationsTitle") })).toBeVisible();
    await page.getByRole("button", { name: t("common.skip") }).click();
    await expect(page.getByRole("heading", { name: t("auth.setup.doneTitle") })).toBeVisible();
    await expect(page.getByRole("list", { name: t("auth.setup.doneSummary") })).toContainText(t("auth.setup.donePhrase"));
    await page.getByRole("link", { name: t("auth.setup.goHome") }).click();
  });

  await expectCurrentPage(page, "home");
});
