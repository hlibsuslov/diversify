import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { MOCK_WALLET } from "../support/mock.ts";
import { askedPositions, wordBox, words } from "../support/setup.ts";
import { installWallet } from "../support/wallet.ts";

test("first run: setup code, master password, recovery phrase, then Home", async ({ page, consoleGuard }) => {
  await installWallet(page, MOCK_WALLET);
  // No owner yet, no vault, no recovery phrase.
  await page.goto("/?mock=setup,vault-new,noseed");

  await test.step("sign in with the setup code", async () => {
    await expect(page.getByRole("heading", { name: t("auth.signIn.setupTitle") })).toBeVisible();
    const code = page.getByRole("textbox", { name: t("auth.signIn.setupCode") });
    // Something that cannot be a code is caught here, before the wallet is asked to sign.
    await code.fill("1A2B");
    await page.keyboard.press("Enter");
    await expect(page.getByText(t("auth.signIn.setupCodeLooksOff"))).toBeVisible();
    await expect(code).toBeFocused();
    // A whole code goes on by itself; one the server refuses leads back to its field.
    consoleGuard.allow(/401/);
    await code.fill("0000-0000-0000");
    await page.getByRole("button", { name: MOCK_WALLET.name }).click();
    await expect(page.getByText(t("auth.walletErrors.wrongCode"))).toBeVisible();
    await expect(code).toBeFocused();
    await code.fill("1a2b 3c4d 5e6f");
    await expect(page.getByRole("heading", { name: t("auth.signIn.ownerTitle") })).toBeVisible();
    await page.getByRole("button", { name: MOCK_WALLET.name }).click();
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
    await page.getByRole("button", { name: t("auth.setup.createPhrase") }).click();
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

  // Destinations and own connections are not asked for here: Home's checklist offers the first, Settings both.
  await expectCurrentPage(page, "home");
});

test("first run: the link from the server log fills in the code and leaves the address bar", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/?mock=setup,vault-new,noseed#setup=1A2B-3C4D-5E6F");
  await expect(page.getByRole("heading", { name: t("auth.signIn.ownerTitle") })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.getByRole("button", { name: t("auth.signIn.changeCode") }).click();
  await expect(page.getByRole("textbox", { name: t("auth.signIn.setupCode") })).toHaveValue("1A2B3C4D5E6F");
  await page.getByRole("button", { name: t("common.continue") }).click();
  await expect(page.getByRole("heading", { name: t("auth.signIn.ownerTitle") })).toBeVisible();
});

test("Home: a destination is optional, so its step can be taken off the list for good", async ({ page }) => {
  await page.goto("/?mock=empty,noseed");
  await page.getByRole("button", { name: t("auth.setup.later") }).click();
  const add = page.getByRole("button", { name: t("home.checklist.addDestination"), exact: true });
  await expect(add).toBeVisible();
  await page.getByRole("button", { name: t("home.checklist.skipDestination") }).click();
  await expect(add).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("list", { name: t("home.checklist.label") })).toBeVisible();
  await expect(add).toHaveCount(0);
});
