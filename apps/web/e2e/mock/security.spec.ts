import type { Page } from "@playwright/test";
import { VAULT_BACKUP_FORMAT } from "@diversify/shared";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

/** Synthetic test data only: the dev mock takes any password except "wrong". */
const PASSWORD = "Correct-Horse-Battery-9";

const section = (page: Page, key: Parameters<typeof t>[0]) => page.getByRole("region", { name: t(key) });

test("security: grouped by access, recovery and unlock methods, with states in words", async ({ page }) => {
  await page.goto("/wallets/security");
  await expect(page.getByRole("heading", { level: 1, name: t("wallets.security.title") })).toBeVisible();

  const access = section(page, "wallets.security.accessTitle");
  await expect(access.getByText(t("wallets.security.unlocked"), { exact: true })).toBeVisible();
  // What locking does to trading is said before the press (paper mode in the default mock).
  await expect(access.getByText(t("wallets.security.lockPaper"))).toBeVisible();

  const recovery = section(page, "wallets.security.recoveryTitle");
  await expect(recovery.getByText(t("wallets.security.backedUp"), { exact: true })).toBeVisible();
  await expect(recovery.getByText(t("wallets.security.backedUpMeans"), { exact: false })).toBeVisible();
  await expect(recovery.getByText(tPlural("wallets.security.importedKeys", 1))).toBeVisible();
  await expect(recovery.getByRole("button", { name: t("wallets.security.download") })).toBeVisible();
  await expect(recovery.getByRole("button", { name: t("wallets.security.restore") })).toBeVisible();

  const unlock = section(page, "wallets.security.unlockTitle");
  await expect(unlock.getByText(t("security.passkeys.empty"))).toBeVisible();
  await expect(unlock.getByText(tPlural("security.passkeys.count", 0), { exact: true })).toBeVisible();
  // No passkeys: no warning about losing them.
  await expect(unlock.getByText(tPlural("wallets.security.passwordRemovesPasskeys", 1))).toHaveCount(0);

  // Locking takes effect only when the server confirms it: the gate then asks for the password.
  await access.getByRole("button", { name: t("wallets.security.lock") }).click();
  await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeVisible();
});

test("security: no phrase and a phrase not backed up offer the right next step", async ({ page }) => {
  await page.goto("/wallets/security?mock=noseed");
  // Without a phrase the setup stepper comes first; "Set up later" leads on to the page that was asked for.
  await page.getByRole("button", { name: t("auth.setup.later") }).click();
  const recovery = section(page, "wallets.security.recoveryTitle");
  await expect(recovery.getByText(t("wallets.security.notSetUp"), { exact: true })).toBeVisible();
  await expect(recovery.getByRole("button", { name: t("wallets.security.create") })).toBeVisible();
  await expect(recovery.getByRole("button", { name: t("wallets.security.import") })).toBeVisible();

  await page.goto("/wallets/security?mock=unbacked");
  await expect(recovery.getByText(t("wallets.security.notBackedUp"), { exact: true })).toBeVisible();
  await expect(recovery.getByRole("button", { name: t("auth.setup.backUpNow") })).toBeVisible();
});

test("security: Show phrase asks for the password, keeps the words out of the page until asked, and clears them", async ({ page, consoleGuard }) => {
  await page.goto("/wallets/security");
  await section(page, "wallets.security.recoveryTitle")
    .getByRole("button", { name: t("wallets.security.showPhrase") })
    .click();
  const dialog = page.getByRole("dialog", { name: t("wallets.security.seed.titleReveal") });
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });

  consoleGuard.allow(/401/);
  await password.fill("wrong");
  await dialog.getByRole("button", { name: t("wallets.security.seed.submitShow") }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();

  await password.fill(PASSWORD);
  await dialog.getByRole("button", { name: t("wallets.security.seed.submitShow") }).click();
  const hidden = dialog.getByRole("list", { name: t("wallets.security.seed.gridHiddenLabel") });
  await expect(hidden).toBeVisible();
  await expect(hidden.getByRole("listitem")).toHaveCount(24);
  // Hidden means absent: only the numbers and the dots are in the page.
  for (const text of await hidden.getByRole("listitem").allInnerTexts()) expect(text).toMatch(/^\d+\s*•+$/);

  await dialog.getByRole("button", { name: t("wallets.security.seed.showWords") }).click();
  const shown = dialog.getByRole("list", { name: t("wallets.security.seed.gridLabel") });
  await expect(shown.getByRole("listitem").first()).toHaveText(/^1\s*[a-z]+$/);
  await dialog.getByRole("button", { name: t("wallets.security.seed.hideWords") }).click();
  await expect(hidden).toBeVisible();

  // Already backed up: no forced check, Done closes and the words leave with the dialog.
  await dialog.getByRole("button", { name: t("common.done") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("list", { name: t("wallets.security.seed.gridHiddenLabel") })).toHaveCount(0);
});

test("security: passkeys with one name are told apart, removal names the key and what is left", async ({ page }) => {
  await page.goto("/wallets/security?mock=passkeys");
  const unlock = section(page, "wallets.security.unlockTitle");
  await expect(unlock.getByText(tPlural("security.passkeys.count", 3), { exact: true })).toBeVisible();
  await expect(unlock.getByText(t("security.passkeys.id", { id: "pA2dZr" }))).toBeVisible();
  await expect(unlock.getByText(t("security.passkeys.id", { id: "eV4xTa" }))).toBeVisible();
  await expect(unlock.getByText(new RegExp(t("security.passkeys.neverUsed")))).toBeVisible();
  await expect(unlock.getByText(t("security.passkeys.otherHost", { host: "panel.example.org" }))).toBeVisible();
  // Changing the password removes them all; that is said on the password row, not in a tooltip.
  await expect(unlock.getByText(tPlural("wallets.security.passwordRemovesPasskeys", 3))).toBeVisible();

  // Cancel removes nothing.
  const removeFirst = unlock.getByRole("button", { name: t("security.passkeys.remove", { name: "YubiKey" }) }).first();
  await removeFirst.click();
  const confirm = page.getByRole("alertdialog", { name: t("security.passkeys.removeTitle", { name: "YubiKey" }) });
  await expect(confirm.getByText(tPlural("security.passkeys.removeLeft", 2), { exact: false })).toBeVisible();
  await confirm.getByRole("button", { name: t("common.cancel") }).click();
  await expect(unlock.getByText(tPlural("security.passkeys.count", 3), { exact: true })).toBeVisible();

  await removeFirst.click();
  await confirm.getByRole("button", { name: t("security.passkeys.removeShort") }).click();
  await expect(confirm).toBeHidden();
  await expect(unlock.getByText(tPlural("security.passkeys.count", 2), { exact: true })).toBeVisible();
  // The remaining names are unique: no ID tags any more.
  await expect(unlock.getByText(/^ID …/)).toHaveCount(0);
});

test("security: a password change warns about passkeys and the list is read again afterwards", async ({ page }) => {
  await page.goto("/wallets/security?mock=passkeys");
  const unlock = section(page, "wallets.security.unlockTitle");
  await unlock.getByRole("button", { name: t("wallets.security.change") }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.security.password.title") });
  await expect(dialog.getByText(tPlural("wallets.security.passwordRemovesPasskeys", 3))).toBeVisible();
  await dialog.getByLabel(t("wallets.security.password.current"), { exact: true }).fill(PASSWORD);
  await dialog.getByLabel(t("wallets.security.password.next"), { exact: true }).fill(`${PASSWORD}-new`);
  await dialog.getByLabel(t("wallets.security.password.confirm")).fill(`${PASSWORD}-new`);
  await dialog.getByRole("button", { name: t("wallets.security.password.submit") }).click();
  await expect(dialog).toBeHidden();
  await expect(unlock.getByText(t("security.passkeys.empty"))).toBeVisible();
});

test("security: restore checks the file first, explains that it only adds, and a refused password changes nothing", async ({ page, consoleGuard }) => {
  await page.goto("/wallets/security");
  await section(page, "wallets.security.recoveryTitle")
    .getByRole("button", { name: t("wallets.security.restore") })
    .click();
  const dialog = page.getByRole("dialog", { name: t("wallets.security.backup.restoreTitle") });
  await expect(dialog.getByText(t("wallets.security.backup.mergeRule"))).toBeVisible();
  const file = dialog.getByLabel(t("wallets.security.backup.file"));
  const submit = dialog.getByRole("button", { name: t("wallets.security.backup.restoreSubmit") });

  const upload = (content: string) => file.setInputFiles({ name: "backup.json", mimeType: "application/json", buffer: Buffer.from(content) });
  await upload("{ broken");
  await expect(dialog.getByText(t("wallets.security.backup.invalidJson"))).toBeVisible();
  const backup = {
    format: VAULT_BACKUP_FORMAT,
    version: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    header: { kdf: "scrypt" },
    seed: "c2VhbGVk",
    wallets: [],
  };
  await upload(JSON.stringify({ ...backup, version: 2 }));
  await expect(dialog.getByText(t("wallets.security.backup.newerVersion"))).toBeVisible();
  await upload(JSON.stringify(backup));
  await expect(dialog.getByText(t("wallets.security.backup.fileHasPhrase"), { exact: false })).toBeVisible();
  await expect(submit).toBeDisabled();

  consoleGuard.allow(/401/);
  await dialog.getByLabel(t("wallets.security.backup.filePassword")).fill("wrong");
  await submit.click();
  await expect(dialog.getByText("That password does not open this backup.")).toBeVisible();
  await dialog.getByRole("button", { name: t("common.cancel") }).click();
  await expect(dialog).toBeHidden();
  await expect(section(page, "wallets.security.recoveryTitle").getByText(t("wallets.security.backedUp"), { exact: true })).toBeVisible();
});
