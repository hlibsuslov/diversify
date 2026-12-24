import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

/**
 * Settings › Integrations on the dev mock: the AI-agent card says only what the keys prove, the setup template never holds a
 * key, a key's secret is shown once, keys that can change things are confirmed first, and revoking names the key.
 */

const keysTable = (page: Page) => page.getByRole("table", { name: t("settings.keys.listLabel") });
const agents = (page: Page) => page.locator("#integration-agents");
const template = (page: Page, client: string) => page.getByLabel(t("settings.mcp.commandLabel", { client }), { exact: true });

test("integrations: two keys — counted per access level, last use named, never 'online'", async ({ page }) => {
  await page.goto("/settings/integrations");
  await expect(agents(page)).toContainText(t("settings.integrations.agentsUsed"));
  await expect(agents(page)).toContainText(tPlural("settings.integrations.keysCount", 2));
  await expect(agents(page)).toContainText(t("settings.keys.scopeRead"));
  await expect(agents(page)).toContainText(t("settings.keys.scopeControl"));
  await expect(agents(page)).not.toContainText(t("settings.keys.scopeAdmin"));
  await expect(agents(page)).toContainText("Claude desktop (MCP)");
  await expect(keysTable(page).getByRole("row")).toHaveCount(3);
  await expect(keysTable(page)).toContainText(t("settings.keys.neverUsed"));
});

test("integrations: no keys — not set up, and the next step is a key", async ({ page }) => {
  await page.goto("/settings/integrations?mock=empty");
  await expect(agents(page)).toContainText(t("settings.telegram.statusOff"));
  await expect(page.getByText(t("settings.keys.none"))).toBeVisible();
  await page.getByRole("button", { name: t("settings.integrations.createKey") }).click();
  await expect(page.getByLabel(t("settings.keys.name"))).toBeFocused();
});

test("integrations: one command per client with nothing to fill in, and templates that never hold a key", async ({ page }) => {
  await page.goto("/settings/integrations");
  await expect(template(page, "Claude Code")).toHaveText("diversify agent setup claude-code");
  await page.getByRole("combobox", { name: t("settings.mcp.client") }).click();
  await page.getByRole("option", { name: "Cursor" }).click();
  await expect(template(page, "Cursor")).toHaveText("diversify agent setup cursor");

  await page.getByText(t("settings.mcp.elsewhere")).click();
  await expect(page.getByLabel(t("settings.mcp.elsewhereLabel", { client: "Cursor" }))).toContainText("diversify mcp config cursor --via-ssh ");
  await page.getByText(t("settings.mcp.noCommand")).click();
  const byHand = page.getByLabel(t("settings.mcp.byHandLabel", { client: "Cursor" }));
  await expect(byHand).toContainText('"mcpServers"');
  await expect(byHand).toContainText('"DIVERSIFY_API_KEY": "<your key>"');
});

test("integrations: a Read key is created at once, its secret shown once and gone after", async ({ page }) => {
  await page.goto("/settings/integrations");
  await page.getByLabel(t("settings.keys.name")).fill("E2E reader");
  await page.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await page.getByRole("button", { name: t("settings.keys.create") }).click();

  const dialog = page.getByRole("dialog", { name: t("settings.keys.copyTitle") });
  const secret = dialog.getByLabel("E2E reader");
  await expect(secret).toHaveValue(/^acr_/);
  const value = await secret.inputValue();
  // Shown only here, never in the texts to copy next to it.
  await expect(page.locator("#connect")).not.toContainText(value);
  await dialog.getByRole("button", { name: t("settings.keys.copied") }).click();
  await expect(dialog).toBeHidden();

  await expect(keysTable(page).getByRole("row")).toHaveCount(4);
  await expect(keysTable(page)).toContainText("E2E reader");
  await expect(page.locator("body")).not.toContainText(value);
  // The form is back to the level it offers first.
  await expect(page.getByRole("radio", { name: t("settings.keys.scopeFull") })).toHaveAttribute("aria-checked", "true");
});

test("integrations: an Admin key asks first and lists what it may and may never do", async ({ page }) => {
  await page.goto("/settings/integrations");
  await page.getByLabel(t("settings.keys.name")).fill("E2E admin");
  await page.getByRole("radio", { name: t("settings.keys.scopeAdmin") }).click();
  await page.getByRole("button", { name: t("settings.keys.create") }).click();

  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(t("settings.keys.createConfirmTitle", { scope: t("settings.keys.scopeAdmin") }));
  await expect(confirm).toContainText(t("settings.keys.neverAdmin"));
  await confirm.getByRole("button", { name: t("common.cancel") }).click();
  await expect(confirm).toBeHidden();
  // Cancel sent nothing.
  await expect(keysTable(page).getByRole("row")).toHaveCount(3);

  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.keys.create") })
    .click();
  await expect(page.getByRole("dialog", { name: t("settings.keys.copyTitle") })).toBeVisible();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();
  await expect(keysTable(page).getByRole("row").filter({ hasText: "E2E admin" })).toContainText(t("settings.keys.scopeAdmin"));
});

test("integrations: Full is offered first, says what it may and never may, and both daily limits are saved", async ({ page }) => {
  await page.goto("/settings/integrations");
  await expect(page.getByRole("radio", { name: t("settings.keys.scopeFull") })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText(t("settings.keys.canFull"))).toBeVisible();
  await expect(page.getByText(t("settings.keys.neverFull"))).toBeVisible();

  const limit = page.getByLabel(t("settings.keys.sendLimit"), { exact: true });
  await expect(limit).toHaveValue("500");
  await limit.fill("-1");
  await page.getByRole("button", { name: t("settings.form.save"), exact: true }).click();
  await expect(page.getByText(t("settings.keys.limitRange"))).toBeVisible();
  await limit.fill("250");
  await page.getByRole("button", { name: t("settings.form.save"), exact: true }).click();
  await expect(page.getByText(t("settings.keys.limitSaved"))).toBeVisible();
  await expect(limit).toHaveValue("250");

  // Raising it asks for the master password; lowering it, above, did not.
  await limit.fill("300");
  await page.getByRole("button", { name: t("settings.form.save"), exact: true }).click();
  const raise = page.getByRole("dialog");
  await raise.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await raise.getByRole("button", { name: t("settings.keys.limitRaiseAction") }).click();
  await expect(raise).toHaveCount(0);
  await expect(limit).toHaveValue("300");

  // The limit for buying is its own: saving it leaves the other as it was.
  const buying = page.getByLabel(t("settings.keys.buyLimit"), { exact: true });
  await expect(buying).toHaveValue("500");
  await buying.fill("600");
  await page.getByRole("button", { name: t("settings.form.save"), exact: true }).click();
  await expect(raise).toContainText(t("settings.keys.buyLimitRaiseDesc"));
  await raise.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await raise.getByRole("button", { name: t("settings.keys.limitRaiseAction") }).click();
  await expect(raise).toHaveCount(0);
  await expect(buying).toHaveValue("600");
  await expect(limit).toHaveValue("300");

  await page.getByLabel(t("settings.keys.name")).fill("E2E full");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  const confirm = page.getByRole("dialog");
  await expect(confirm).toContainText(t("settings.keys.neverFull"));
  const create = confirm.getByRole("button", { name: t("settings.keys.create") });
  await expect(create).toBeDisabled();
  await confirm.getByLabel(t("auth.vault.masterPassword")).fill("wrong");
  await create.click();
  // A wrong password creates nothing and leaves the dialog open for another try.
  await expect(confirm.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await confirm.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await create.click();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();
  await expect(keysTable(page).getByRole("row").filter({ hasText: "E2E full" })).toContainText(t("settings.keys.scopeFull"));
});

test("integrations: revoking names the key and can be cancelled", async ({ page }) => {
  await page.goto("/settings/integrations");
  const revoke = page.getByRole("button", { name: t("settings.keys.revokeAria", { name: "Ops script" }) });
  await revoke.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(t("settings.keys.revokeTitle", { name: "Ops script" }));
  await expect(dialog).toContainText(t("settings.keys.scopeControl"));
  await expect(dialog).toContainText(t("settings.keys.neverUsed"));
  await dialog.getByRole("button", { name: t("common.cancel") }).click();
  await expect(keysTable(page).getByRole("row")).toHaveCount(3);

  await revoke.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.keys.revokeConfirm") })
    .click();
  await expect(keysTable(page).getByRole("row")).toHaveCount(2);
  await expect(keysTable(page)).not.toContainText("Ops script");
});

test("integrations: Manage opens Telegram on the Notifications page, and Back returns to the card", async ({ page }) => {
  await page.goto("/settings/integrations?mock=tg-active");
  await page
    .locator("#integration-telegram")
    .getByRole("link", { name: t("settings.integrations.manage") })
    .click();
  await expect(page).toHaveURL(/\/settings\/notifications#telegram$/);
  await page.getByRole("link", { name: t("settings.integrations.backToIntegrations") }).click();
  await expect(page).toHaveURL(/\/settings\/integrations#integration-telegram$/);
});

test("integrations: a key's own limits are set when it is made, shown in the list and edited; giving more takes the password", async ({ page }) => {
  await page.goto("/settings/integrations");
  await page.getByLabel(t("settings.keys.name")).fill("E2E agent");
  await page.getByText(t("settings.keys.boundsOptional")).click();
  await page.getByRole("radio", { name: t("settings.keys.strategiesChosen") }).click();
  await page.locator("#api-keys").getByRole("checkbox").first().check();
  await page.getByLabel(t("settings.keys.ownBuy")).fill("-5");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await expect(page.getByText(t("settings.keys.limitRange"))).toBeVisible();
  await page.getByLabel(t("settings.keys.ownBuy")).fill("50");
  await page.getByLabel(t("settings.keys.lastDay")).fill("2027-01-31");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await page.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: t("settings.keys.create") })
    .click();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();

  const row = keysTable(page).getByRole("row").filter({ hasText: "E2E agent" });
  await expect(row).toContainText(tPlural("settings.keys.boundStrategies", 1));
  await expect(row).toContainText(t("settings.keys.boundBuy", { usd: "$50.00" }));
  await expect(row).toContainText("2027");

  // Less: saved at once.
  const edit = page.getByRole("dialog", { name: t("settings.keys.boundsTitle", { name: "E2E agent" }) });
  await row.getByRole("button", { name: t("settings.keys.boundsAria", { name: "E2E agent" }) }).click();
  await edit.getByLabel(t("settings.keys.ownBuy")).fill("20");
  await edit.getByRole("button", { name: t("settings.form.save") }).click();
  await expect(edit).toHaveCount(0);
  await expect(row).toContainText(t("settings.keys.boundBuy", { usd: "$20.00" }));

  // More: the master password first.
  await row.getByRole("button", { name: t("settings.keys.boundsAria", { name: "E2E agent" }) }).click();
  await edit.getByRole("radio", { name: t("settings.keys.strategiesAll") }).click();
  await edit.getByLabel(t("settings.keys.ownBuy")).fill("");
  await edit.getByLabel(t("settings.keys.lastDay")).fill("");
  await edit.getByRole("button", { name: t("settings.form.save") }).click();
  const confirm = page.getByRole("dialog", { name: t("settings.keys.widenTitle", { name: "E2E agent" }) });
  await confirm.getByLabel(t("auth.vault.masterPassword")).fill("wrong");
  await confirm.getByRole("button", { name: t("settings.form.save") }).click();
  await expect(confirm).toContainText(t("auth.vault.wrongPassword"));
  await confirm.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await confirm.getByRole("button", { name: t("settings.form.save") }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).not.toContainText("$20.00");
});

test("integrations: an agent's code gives it a key: who asks, full access as asked, its limits, one approval", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/40[14]/);
  await page.goto("/settings/integrations#connect=KLMN-PQRS");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(t("settings.connect.title", { name: "claude-code@laptop" }));
  await expect(dialog).toContainText("KLMN-PQRS");
  await expect(dialog).toContainText("192.168.1.20");
  // The link is used up: reloading asks nothing again.
  await expect(page).not.toHaveURL(/KLMN/);
  await expect(dialog.getByRole("radio", { name: t("settings.keys.scopeFull") })).toHaveAttribute("aria-checked", "true");
  await expect(dialog).toContainText(t("settings.connect.paper"));
  await expect(dialog).toContainText(t("settings.keys.boundBuy", { usd: "$500.00" }));
  await dialog.getByText(t("settings.connect.limits")).click();
  await dialog.getByLabel(t("settings.keys.ownBuy")).fill("50");
  const approve = dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true });
  await expect(approve).toBeDisabled();
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await password.fill("wrong");
  await approve.click();
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await password.fill("Correct-Horse-Battery-9");
  await approve.click();
  await expect(dialog).toBeHidden();
  const row = keysTable(page).getByRole("row").filter({ hasText: "claude-code@laptop" });
  await expect(row).toContainText(t("settings.keys.scopeFull"));
  await expect(row).toContainText("$50");
});

test("integrations: a code typed on the wrong page goes to the right one; less access takes no password", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/404/);
  await page.goto("/settings/account");
  const typed = (label: string, code: string) => page.getByLabel(label).fill(code);
  await typed(t("settings.terminal.code"), "klmnpqrs");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("claude-code@laptop");
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await expect(dialog.getByLabel(t("auth.vault.masterPassword"))).toHaveCount(0);
  await dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(keysTable(page)).toContainText("claude-code@laptop");

  await typed(t("settings.connect.code"), "ZZZZ-ZZZZ");
  await page.keyboard.press("Enter");
  await expect(page.getByText(t("settings.connect.unknownCode"))).toBeVisible();
  await typed(t("settings.connect.code"), "BCDF-GHJK");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\/account/);
  await expect(page.getByLabel(t("settings.terminal.code"))).toHaveValue("BCDF-GHJK");
});

test("integrations: ChatGPT gets a code once its limits and the password are in, and its key says Internet", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  await page.goto("/settings/integrations#hosted");
  await page.locator("#hosted").getByRole("button", { name: "ChatGPT" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(t("settings.hosted.anywhere"));
  await expect(dialog).toContainText(t("settings.keys.boundBuy", { usd: "$100.00" }));
  const get = dialog.getByRole("button", { name: t("settings.hosted.getCode"), exact: true });
  await expect(get).toBeDisabled();
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await password.fill("wrong");

  // It can't go without a limit of its own or an end.
  await dialog.getByText(t("settings.connect.limits")).click();
  await dialog.getByLabel(t("settings.keys.ownBuy")).fill("");
  await dialog.getByLabel(t("settings.keys.lastDay")).fill("");
  await get.click();
  await expect(dialog.getByText(t("settings.keys.limitNeeded"))).toBeVisible();
  await expect(dialog.getByText(t("settings.keys.lastDayNeeded", { days: "90" }))).toBeVisible();
  await dialog.getByLabel(t("settings.keys.ownBuy")).fill("40");
  await dialog.getByLabel(t("settings.keys.lastDay")).fill(new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10));
  await get.click();
  await expect(dialog.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await password.fill("Correct-Horse-Battery-9");
  await get.click();

  await expect(dialog.getByLabel(t("settings.hosted.address"), { exact: true })).toHaveValue("https://mcp.example.com/mcp");
  await expect(dialog.getByLabel(t("settings.hosted.code"), { exact: true })).toHaveValue(/^[\w-]{43}$/);
  await expect(dialog).toContainText(t("settings.hosted.onlyThere", { host: "mcp.example.com" }));
  await dialog.getByRole("button", { name: t("settings.hosted.done"), exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = keysTable(page).getByRole("row").filter({ hasText: "ChatGPT" });
  await expect(row).toContainText("$40");
  await expect(row.getByText(t("settings.keys.internet")).filter({ visible: true })).toHaveCount(1);

  // Even a Read key takes the password: it works from anywhere.
  await page.locator("#hosted").getByRole("button", { name: "Claude" }).click();
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await expect(password).toBeVisible();
});

test("integrations: without a public address there is a key for a tunnel, and how to get an address", async ({ page }) => {
  await page.goto("/settings/integrations?mock=empty");
  const hosted = page.locator("#hosted");
  await expect(hosted).toContainText(t("settings.hosted.noAddress"));
  await expect(hosted.getByRole("button", { name: "ChatGPT" })).toHaveCount(0);
  await hosted.getByRole("button", { name: t("settings.hosted.makeKey") }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(t("settings.connect.limits")).click();
  await dialog.getByLabel(t("settings.keys.name")).fill("Tunnel");
  await dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill("Correct-Horse-Battery-9");
  await dialog.getByRole("button", { name: t("settings.keys.create"), exact: true }).click();
  await expect(dialog.getByLabel(t("settings.hosted.key"), { exact: true })).toHaveValue(/^acr_/);
  await dialog.getByRole("button", { name: t("settings.hosted.done"), exact: true }).click();
  await hosted.getByRole("link", { name: t("help.learnMore") }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(t("help.topics.hostedApps.title"));
});
