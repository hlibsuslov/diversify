import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { MOCK_WALLET } from "../support/mock.ts";
import { askedPositions, wordBox, words } from "../support/setup.ts";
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
    // What the panel asks the API for, read off the mock's fetch: the phrase alone, no wallet.
    await page.evaluate(() => {
      const sent: unknown[] = [];
      Object.assign(window, { seedRequests: sent });
      const mock = window.fetch;
      window.fetch = (input, init) => {
        if (String(input) === "/api/vault/seed") sent.push(JSON.parse(String(init?.body)));
        return mock(input, init);
      };
    });
    await page.getByRole("button", { name: t("wallets.security.seed.submitCreate") }).click();
    const phrase = await words(page);
    expect(phrase).toHaveLength(24);
    // Each strategy derives its own address when it is created; setup no longer asks for deposit wallets.
    expect(await page.evaluate(() => (window as unknown as { seedRequests: unknown[] }).seedRequests)).toEqual([{ mode: "generate", words: 24 }]);
    await page.getByRole("button", { name: t("wallets.security.seed.written") }).click();

    // Three positions are asked, at random: read which from the labels ("Word 7").
    const positions = await askedPositions(page);
    const word = (n: number) => wordBox(page, n);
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

  await test.step("destinations: the saved ones are listed", async () => {
    await expect(page.getByRole("heading", { name: t("auth.setup.destinationsTitle") })).toBeVisible();
    // The dev mock already has saved addresses, so once they load the step offers Continue instead of Skip.
    await expect(page.getByRole("status", { name: t("auth.setup.destinationsLoading") })).toHaveCount(0);
    await expect(page.getByText(t("auth.setup.added")).first()).toBeVisible();
    await page.getByRole("button", { name: t("common.continue") }).click();
  });

  await test.step("connections: optional, skipped; the last step leads Home", async () => {
    await expect(page.getByRole("heading", { name: t("auth.setup.connectionsTitle") })).toBeVisible();
    await expect(page.getByRole("region", { name: t("settings.connections.keysTitle") })).toBeVisible();
    await page.getByRole("button", { name: t("common.skip") }).click();
    await expect(page.getByRole("heading", { name: t("auth.setup.doneTitle") })).toBeVisible();
    const summary = page.getByRole("list", { name: t("auth.setup.doneSummary") });
    await expect(summary).toContainText(t("auth.setup.donePhrase"));
    await expect(summary).not.toContainText(t("auth.setup.doneNoDestinations"));
    await page.getByRole("link", { name: t("auth.setup.goHome") }).click();
  });

  await expectCurrentPage(page, "home");
});
