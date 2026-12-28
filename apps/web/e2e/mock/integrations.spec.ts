import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

/**
 * Settings › Agents & API keys on the dev mock: the page and the Overview say only what the keys prove, the setup template
 * never holds a key, a new key is made in a dialog and its secret is shown once, keys that can change things are confirmed
 * first, and revoking names the key.
 */

const keysTable = (page: Page) => page.getByRole("table", { name: t("settings.keys.listLabel") });
/** Opens the "New key" dialog from the head of the keys card. */
async function newKey(page: Page) {
  await page
    .locator("#api-keys")
    .getByRole("button", { name: t("settings.shell.newKey.button") })
    .click();
  const dialog = page.getByRole("dialog", { name: t("settings.shell.newKey.title") });
  await expect(dialog).toBeVisible();
  return dialog;
}
const guide = (page: Page) => page.locator("#connect");
const choose = (page: Page, name: string | RegExp) =>
  guide(page)
    .getByRole("radio", { name, exact: typeof name === "string" })
    .click();
const step = (page: Page, name: string) =>
  guide(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
const line = (page: Page, label: string) => guide(page).getByRole("group", { name: label, exact: true });
const figure = (page: Page, label: string) => guide(page).getByRole("figure", { name: label, exact: true });
/** The mock's request "appears" by itself; the owner types its code and says yes with a Read key, which takes no password. */
async function approve(page: Page, name: string) {
  await expect(step(page, t("settings.guide.step.ask"))).toContainText(t("settings.guide.asking", { name }));
  await guide(page).getByLabel(t("settings.connect.code")).fill("klmnpqrs");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(t("settings.connect.title", { name }));
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true }).click();
  await expect(dialog).toBeHidden();
}

test("integrations: three keys — each with its own access and limits, the last use named on the Overview, never 'online'", async ({ page }) => {
  // The columns follow the table's own width, and limits get their own one only when it is wide.
  await page.setViewportSize({ width: 1708, height: 960 });
  await page.goto("/settings/integrations");
  const rows = keysTable(page).getByRole("row");
  await expect(rows).toHaveCount(4);
  // Access is per key: a Read and a Control key are not "Admin", and neither says the other's level.
  const local = rows.filter({ hasText: "Claude desktop (MCP)" });
  await expect(local).toContainText(t("settings.keys.scopeRead"));
  await expect(local).not.toContainText(t("settings.keys.scopeAdmin"));
  await expect(rows.filter({ hasText: "Ops script" })).toContainText(t("settings.keys.scopeControl"));
  await expect(rows.filter({ hasText: "Ops script" })).not.toContainText(t("settings.keys.scopeAdmin"));
  // The key made for the internet says so, and its own limits have a column of their own.
  const remote = rows.filter({ hasText: "Hosted agent" });
  await expect(remote).toContainText(t("settings.keys.scopeAdmin"));
  await expect(remote.getByText(t("settings.keys.internet")).filter({ visible: true })).toHaveCount(1);
  await expect(local.getByText(t("settings.keys.internet"))).toHaveCount(0);
  await expect(keysTable(page).getByRole("columnheader", { name: t("settings.keys.colOwn") })).toBeVisible();
  await expect(remote.getByText(t("settings.keys.boundBuy", { usd: "$50.00" }), { exact: false }).filter({ visible: true })).toHaveCount(1);
  await expect(keysTable(page)).toContainText(t("settings.keys.neverUsed"));

  await page
    .getByRole("navigation", { name: t("settings.nav.label") })
    .getByRole("link", { name: t("settings.shell.pages.overview") })
    .click();
  const access = page.locator("[data-settings-content]").getByRole("region", { name: t("settings.shell.ask.access") });
  // Each access level with its count; the menu beside it says how many keys there are.
  for (const scope of ["scopeRead", "scopeControl", "scopeAdmin"] as const) await expect(access).toContainText(`${t(`settings.keys.${scope}`)} ×1`);
  await expect(
    page.getByRole("navigation", { name: t("settings.nav.label") }).getByRole("link", { name: t("settings.shell.pages.integrations") }),
  ).toContainText("3");
  await expect(access).toContainText(t("settings.keys.colLastUsed"));
  await expect(access).not.toContainText(/online|connected/i);
});

test("integrations: no keys — the list says so, and the next step is a key", async ({ page }) => {
  await page.goto("/settings/integrations?mock=empty");
  await expect(page.getByText(t("settings.keys.none"))).toBeVisible();
  const dialog = await newKey(page);
  await expect(dialog.getByLabel(t("settings.keys.name"))).toBeFocused();
  // Closing it sends nothing.
  await dialog.getByRole("button", { name: t("common.cancel") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t("settings.keys.none"))).toBeVisible();
});

test("integrations: the two cards that moved keep their old addresses", async ({ page }) => {
  await page.goto("/settings/integrations?mock=tg-active#integration-telegram");
  await expect(page).toHaveURL(/\/settings\/notifications\?mock=tg-active#telegram$/);
  await expect(page.locator("#telegram")).toBeInViewport();
  await page.goto("/settings/integrations#integration-agents");
  await expect(page).toHaveURL(/\/settings\/integrations#api-keys$/);
  await expect(keysTable(page)).toBeInViewport();
});

test("integrations: the guide over SSH leads from the sign-in to a connected client", async ({ page }) => {
  await page.goto("/settings/integrations?mock=no-https#connect");
  await expect(guide(page)).toContainText(t("settings.guide.noHttps"));
  await choose(page, "Codex CLI");
  // No line with a gap: the sign-in is asked for first.
  await expect(guide(page).getByText(t("settings.guide.needSsh")).first()).toBeVisible();
  await expect(line(page, t("settings.guide.askLabel"))).toHaveCount(0);
  await guide(page).getByLabel(t("settings.guide.ssh")).fill("me@box");
  await expect(line(page, t("settings.guide.askLabel"))).toHaveText(
    "ssh me@box docker exec -i diversify-on-demand node apps/mcp/src/cli.ts connect --profile codex-laptop --timeout 10m",
  );

  // What the SSH key reaches is said before the first command; narrowing it is one fold away.
  await expect(guide(page)).toContainText(t("settings.guide.sshReach"));
  await guide(page).getByText(t("settings.guide.restrict")).click();
  const restrict = figure(page, t("settings.guide.restrictLabel"));
  await expect(restrict).toContainText("~/.ssh/authorized_keys");
  await expect(restrict).toContainText('mcp serve --profile codex-laptop",restrict');
  await approve(page, "codex-laptop@laptop");
  const add = figure(page, t("settings.guide.addLabel", { client: "Codex CLI" }));
  await expect(add).toContainText("config.toml");
  await expect(add).toContainText("[mcp_servers.diversify]");
  await expect(add).toContainText("BatchMode=yes");
  await expect(figure(page, t("settings.guide.promptLabel"))).toContainText(t("settings.guide.prompt"));
  await expect(
    guide(page)
      .locator("[aria-live=polite]")
      .filter({ hasText: t("settings.guide.waitingCall", { client: "Codex CLI" }) }),
  ).toHaveCount(1);
  await expect(page).toHaveURL(/key=codex-laptop%40laptop/);
  // The mock's AI calls a little later.
  await expect(
    guide(page)
      .getByText(t("settings.guide.connected", { client: "Codex CLI" }))
      .last(),
  ).toBeVisible();
  await expect(keysTable(page)).toContainText("codex-laptop@laptop");
  await guide(page)
    .getByRole("button", { name: t("settings.guide.again") })
    .click();
  await expect(page).not.toHaveURL(/key=/);
});

test("integrations: with an https address there is no sign-in to type, and nothing to add by hand", async ({ page }) => {
  await page.goto("/settings/integrations#connect");
  await expect(line(page, t("settings.guide.installLabel"))).toHaveText("npm install -g https://diversify.example.ts.net/cli/diversify.tgz");
  await expect(line(page, t("settings.guide.askLabel"))).toHaveText(
    "diversify agent setup claude-code --url https://diversify.example.ts.net --profile claude-code-laptop",
  );
  await expect(guide(page).getByLabel(t("settings.guide.ssh"))).toHaveCount(0);
  await expect(guide(page).getByText(t("settings.guide.sshReach"))).toHaveCount(0);
  await expect(step(page, t("settings.guide.step.add", { client: "Claude Code" }))).toHaveCount(0);
  await approve(page, "claude-code@laptop");
  await expect(
    guide(page)
      .getByText(t("settings.guide.connected", { client: "Claude Code" }))
      .last(),
  ).toBeVisible();
});

test("integrations: a sign-in that is none gives no line", async ({ page }) => {
  await page.goto("/settings/integrations#connect");
  await choose(page, "SSH");
  const ssh = guide(page).getByLabel(t("settings.guide.ssh"));
  await ssh.fill("-oProxyCommand=x");
  await expect(guide(page).getByText(t("settings.guide.sshBad"))).toBeVisible();
  await expect(ssh).toHaveAttribute("aria-invalid", "true");
  await expect(line(page, t("settings.guide.askLabel"))).toHaveCount(0);
});

test("integrations: a reload goes on where the person was", async ({ page }) => {
  await page.goto("/settings/integrations#connect");
  await choose(page, "Cursor");
  await choose(page, "SSH");
  await guide(page).getByLabel(t("settings.guide.ssh")).pressSequentially("me@box");
  await guide(page).getByLabel(t("settings.guide.machine")).fill("desk");
  await expect(page).toHaveURL(/machine=desk/);
  await page.reload();
  await expect(guide(page).getByRole("radio", { name: "Cursor" })).toBeChecked();
  await expect(guide(page).getByLabel(t("settings.guide.ssh"))).toHaveValue("me@box");
  await expect(line(page, t("settings.guide.askLabel"))).toContainText("ssh me@box ");
  await expect(line(page, t("settings.guide.askLabel"))).toContainText("--profile cursor-desk");
});

test("integrations: on this server the line runs here", async ({ page }) => {
  await page.goto("/settings/integrations#connect");
  await choose(page, t("settings.guide.place.server"));
  await expect(line(page, t("settings.guide.askLabel"))).toHaveText(
    "docker exec -i diversify-on-demand node apps/mcp/src/cli.ts connect --profile claude-code --timeout 10m",
  );
});

test("integrations: the guide fits a 360 px screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  for (const query of ["", "?ssh=me%40box&via=ssh&client=codex", "?where=app&mock=empty&host=mcp.example.com"]) {
    await page.goto(`/settings/integrations${query}#connect`);
    await expect(guide(page).getByRole("listitem").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }
});

test("integrations: a Read key is created at once, its secret shown once and gone after", async ({ page }) => {
  await page.goto("/settings/integrations");
  await newKey(page);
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

  await expect(keysTable(page).getByRole("row")).toHaveCount(5);
  await expect(keysTable(page)).toContainText("E2E reader");
  await expect(page.locator("body")).not.toContainText(value);
  // The form is back to the level it offers first, and empty.
  const again = await newKey(page);
  await expect(again.getByRole("radio", { name: t("settings.keys.scopeFull") })).toHaveAttribute("aria-checked", "true");
  await expect(again.getByLabel(t("settings.keys.name"))).toHaveValue("");
});

test("integrations: an Admin key asks first and lists what it may and may never do", async ({ page }) => {
  await page.goto("/settings/integrations");
  await newKey(page);
  await page.getByLabel(t("settings.keys.name")).fill("E2E admin");
  await page.getByRole("radio", { name: t("settings.keys.scopeAdmin") }).click();
  await page.getByRole("button", { name: t("settings.keys.create") }).click();

  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(t("settings.keys.createConfirmTitle", { scope: t("settings.keys.scopeAdmin") }));
  await expect(confirm).toContainText(t("settings.keys.neverAdmin"));
  await confirm.getByRole("button", { name: t("common.cancel") }).click();
  await expect(confirm).toBeHidden();
  // Cancel sent nothing and the form is back as it was.
  await expect(page.getByLabel(t("settings.keys.name"))).toHaveValue("E2E admin");

  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.keys.create") })
    .click();
  await expect(page.getByRole("dialog", { name: t("settings.keys.copyTitle") })).toBeVisible();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();
  // One key more than the two there were: the cancelled try made none.
  await expect(keysTable(page).getByRole("row")).toHaveCount(5);
  await expect(keysTable(page).getByRole("row").filter({ hasText: "E2E admin" })).toContainText(t("settings.keys.scopeAdmin"));
});

test("integrations: Full is offered first, says what it may and never may, and both daily limits are saved", async ({ page }) => {
  await page.goto("/settings/integrations");
  const form = await newKey(page);
  await expect(form.getByRole("radio", { name: t("settings.keys.scopeFull") })).toHaveAttribute("aria-checked", "true");
  await expect(form.getByText(t("settings.keys.canFull"))).toBeVisible();
  await expect(form.getByText(t("settings.keys.neverFull"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();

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

  await newKey(page);
  await page.getByLabel(t("settings.keys.name")).fill("E2E full");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  const confirm = page.getByRole("dialog", { name: t("settings.keys.createConfirmTitle", { scope: t("settings.keys.scopeFull") }) });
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
  await expect(keysTable(page).getByRole("row")).toHaveCount(4);

  await revoke.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.keys.revokeConfirm") })
    .click();
  await expect(keysTable(page).getByRole("row")).toHaveCount(3);
  await expect(keysTable(page)).not.toContainText("Ops script");
});

test("integrations: a key's own limits are set when it is made, shown in the list and edited; giving more takes the password", async ({ page }) => {
  await page.goto("/settings/integrations");
  const form = await newKey(page);
  await page.getByLabel(t("settings.keys.name")).fill("E2E agent");
  const size = () => form.evaluate((el) => [el.clientWidth, el.clientHeight]);
  const initialSize = await size();
  await page.getByText(t("settings.keys.boundsOptional")).click();
  await page.getByRole("radio", { name: t("settings.keys.strategiesChosen") }).click();
  await form.getByRole("checkbox").first().check();
  expect(await size()).toEqual(initialSize);
  await page.getByLabel(t("settings.keys.ownBuy")).fill("-5");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await expect(page.getByText(t("settings.keys.limitRange"))).toBeVisible();
  await page.getByLabel(t("settings.keys.ownBuy")).fill("50");
  await page.getByLabel(t("settings.keys.lastDay")).fill("2027-01-31");
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await page.getByLabel(t("auth.vault.masterPassword")).fill("correct horse battery");
  await page
    .getByRole("dialog", { name: t("settings.keys.createConfirmTitle", { scope: t("settings.keys.scopeFull") }) })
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
  await expect(dialog.getByRole("definition").filter({ hasText: "$500.00" })).toHaveCount(2);
  await dialog.getByText(t("settings.connect.limits")).click();
  await dialog.getByLabel(t("settings.keys.ownBuy")).fill("50");
  const approve = dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true });
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  // Without the password nothing is approved: the press leads to the field.
  await approve.click();
  await expect(password).toBeFocused();
  await expect(dialog.getByText(t("auth.vault.passwordNeeded"))).toBeVisible();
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
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("claude-code@laptop");
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await expect(dialog.getByLabel(t("auth.vault.masterPassword"))).toHaveCount(0);
  await dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(keysTable(page)).toContainText("claude-code@laptop");

  // On a fresh visit the guide waits for this very code.
  await page.goto("/settings/integrations");
  await typed(t("settings.connect.code"), "ZZZZ-ZZZZ");
  await expect(page.getByText(t("settings.connect.unknownCode"))).toBeVisible();
  await typed(t("settings.connect.code"), "BCDF-GHJK");
  await expect(page).toHaveURL(/\/settings\/account/);
  await expect(page.getByLabel(t("settings.terminal.code"))).toHaveValue("BCDFGHJK");
});

test("integrations: ChatGPT gets a code once its limits and the password are in, and its key says Internet", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  await page.goto("/settings/integrations#hosted");
  // The old section's address lands on the guide.
  await expect(page).toHaveURL(/#connect$/);
  await choose(page, t("settings.guide.place.app"));
  await guide(page)
    .getByRole("button", { name: t("settings.hosted.getCode"), exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(t("settings.hosted.anywhere"));
  await expect(dialog.getByRole("definition").filter({ hasText: "$100.00" })).toHaveCount(2);
  const get = dialog.getByRole("button", { name: t("settings.hosted.getCode"), exact: true });
  const password = dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  // Without the password no code is asked for: the press leads to the field.
  await get.click();
  await expect(password).toBeFocused();
  await expect(dialog.getByText(t("auth.vault.passwordNeeded"))).toBeVisible();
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

  await expect(
    guide(page)
      .getByText(t("settings.guide.connected", { client: "ChatGPT" }))
      .last(),
  ).toBeVisible();

  // Even a Read key takes the password: it works from anywhere.
  await choose(page, "Claude");
  await guide(page)
    .getByRole("button", { name: t("settings.hosted.getCode"), exact: true })
    .click();
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await expect(password).toBeVisible();
});

test("integrations: without a public address the guide gives the lines that open one", async ({ page }) => {
  await page.goto("/settings/integrations?mock=empty#connect");
  await choose(page, t("settings.guide.place.app"));
  await expect(guide(page)).toContainText(t("settings.guide.needHost"));
  const env = figure(page, t("settings.guide.envLabel"));
  await expect(env).toHaveCount(0);
  await guide(page).getByLabel(t("settings.guide.host")).fill("mcp.example.com");
  await expect(env).toContainText("DIVERSIFY_PUBLIC_MCP_HOST=mcp.example.com");
  await expect(line(page, t("settings.guide.startLabel"))).toHaveText("docker compose --profile public-funnel up -d --build");

  // OpenAI's tunnel publishes nothing: a key instead of a code.
  await choose(page, /OpenAI/);
  await expect(env).not.toContainText("DIVERSIFY_PUBLIC_MCP_HOST");
  await guide(page)
    .getByRole("button", { name: t("settings.guide.makeKey") })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(t("settings.connect.limits")).click();
  await dialog.getByLabel(t("settings.keys.name")).fill("Tunnel");
  await dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill("Correct-Horse-Battery-9");
  await dialog.getByRole("button", { name: t("settings.keys.create"), exact: true }).click();
  await expect(dialog.getByLabel(t("settings.hosted.key"), { exact: true })).toHaveValue(/^acr_/);
  await dialog.getByRole("button", { name: t("settings.hosted.done"), exact: true }).click();
  await expect(
    guide(page)
      .getByText(t("settings.guide.connected", { client: "ChatGPT" }))
      .last(),
  ).toBeVisible();
});

test("integrations: a printed link sets the guide to the client that asked", async ({ page }) => {
  await page.goto("/settings/integrations?where=app&mock=no-https#connect");
  await choose(page, t("settings.guide.place.computer"));
  await choose(page, "Codex CLI");
  await guide(page).getByLabel(t("settings.guide.ssh")).fill("me@box");
  await approve(page, "codex-laptop@laptop");
  await choose(page, "Cursor");
  // The mock's printed code is claude-code's: the guide follows it, not the tile that was chosen.
  await page.evaluate(() => (location.hash = "#connect=KLMN-PQRS"));
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await dialog.getByRole("button", { name: t("settings.connect.approve"), exact: true }).click();
  await expect(guide(page).getByRole("radio", { name: "Claude Code" })).toBeChecked();
  await expect(
    guide(page)
      .getByText(t("settings.guide.connected", { client: "Claude Code" }))
      .last(),
  ).toBeVisible();
});

test("integrations: an approval made elsewhere is noticed; another word starts over", async ({ page }) => {
  await page.goto("/settings/integrations?mock=no-https&ssh=me%40box#connect");
  await expect(line(page, t("settings.guide.askLabel"))).toBeVisible();
  await expect(guide(page)).toContainText(t("settings.guide.waitingRequest"));
  // As another tab's yes would: a key of this line's name appears in the list.
  await newKey(page);
  await page.getByLabel(t("settings.keys.name")).fill("claude-code-laptop@elsewhere");
  await page.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await page.getByRole("button", { name: t("settings.keys.create") }).click();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();
  await expect(page).toHaveURL(/key=claude-code-laptop%40elsewhere/);
  await expect(step(page, t("settings.guide.step.approve"))).toContainText(t("settings.guide.done"));

  await guide(page).getByLabel(t("settings.guide.machine")).fill("desk");
  await expect(page).not.toHaveURL(/key=/);
  await expect(step(page, t("settings.guide.step.approve"))).not.toContainText(t("settings.guide.done"));
  await expect(line(page, t("settings.guide.askLabel"))).toContainText("--profile claude-code-desk");
});

test("integrations: another connection starts at the word, and 'Already connected' has its answer", async ({ page }) => {
  await page.goto("/settings/integrations#connect");
  await guide(page).getByText(t("settings.guide.stuck")).click();
  await expect(guide(page)).toContainText(t("settings.guide.trouble.already.sign"));
  await expect(guide(page)).toContainText(t("settings.guide.trouble.already.answer"));
  await approve(page, "claude-code@laptop");
  await guide(page)
    .getByRole("button", { name: t("settings.guide.again") })
    .click();
  await expect(guide(page).getByLabel(t("settings.guide.machine"))).toBeFocused();
});

test("integrations: a key nobody picked up is said, and the line is offered again", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/settings/integrations?mock=not-collected#connect");
  await approve(page, "claude-code@laptop");
  await expect(guide(page).getByText(t("settings.guide.lost")).last()).toBeVisible({ timeout: 30_000 });
  await expect(guide(page)).not.toContainText(t("settings.guide.stuck"));
  await guide(page)
    .getByRole("button", { name: t("settings.guide.askAgain") })
    .click();
  await expect(step(page, t("settings.guide.step.ask")).locator("summary")).toBeFocused();
  await expect(line(page, t("settings.guide.askLabel"))).toBeVisible();
});

test("integrations: without a wallet sign-in the guide stops asking and points to a new key", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/403/);
  await page.goto("/settings/integrations?mock=no-wallet#connect");
  await expect(guide(page)).toContainText(t("settings.guide.noRequests"));
});

test("integrations: an amount the level has no use for neither blocks a key nor goes with it", async ({ page }) => {
  await page.goto("/settings/integrations");
  const form = await newKey(page);
  await page.getByLabel(t("settings.keys.name")).fill("E2E hidden");
  await page.getByText(t("settings.keys.boundsOptional")).click();
  await page.getByLabel(t("settings.keys.ownBuy")).fill("-5");
  await form.getByRole("radio", { name: t("settings.keys.scopeRead") }).click();
  await form.getByRole("button", { name: t("settings.keys.create") }).click();
  await page.getByRole("button", { name: t("settings.keys.copied") }).click();
  const row = keysTable(page).getByRole("row").filter({ hasText: "E2E hidden" });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("$");
});
