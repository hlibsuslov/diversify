import type { Execution, Wallet } from "@diversify/shared";
import { chooseStrategySection, createStrategy, expectCurrentPage, goTo, goToSettingsPage, openAccountMenu } from "../support/app.ts";
import { basketRow, pickToken } from "../support/basket.ts";
import { t } from "../support/i18n.ts";
import { finishFirstRun } from "../support/setup.ts";
import { installWallet } from "../support/wallet.ts";
import { expect, test } from "./fixtures.ts";
import { api, MOCK_USD, simulateDeposit, strategyNamed } from "./server.ts";
import { IMPOSTOR, OWNER, STRANGER } from "./wallets.ts";

// In order, on one server (see fixtures.ts): the first test makes the owner, the others need one to exist.
test.describe.configure({ mode: "serial" });

const PASSWORD = "Correct-Horse-Battery-9";
const BASKET = "E2E simulator basket";
const STRATEGY = "E2E paper strategy";

test("owner: sign-in, vault, strategy, deposits, emergency stop, lock and sign-out against a real server", async ({ page, realServer }) => {
  test.slow();
  await installWallet(page, OWNER);
  await page.goto("/");

  await test.step("the first wallet to sign with the setup code becomes the owner", async () => {
    await expect(page.getByRole("heading", { name: t("auth.signIn.setupTitle") })).toBeVisible();
    await page.getByRole("textbox", { name: t("auth.signIn.setupCode") }).fill(realServer.setupCode);
    await page.getByRole("button", { name: t("common.continue") }).click();
    await page.getByRole("button", { name: OWNER.name }).click();
    await expect(page.getByRole("heading", { name: t("auth.vault.createTitle") })).toBeVisible();
    expect(await api(page, "GET", "/api/auth/session")).toMatchObject({ authenticated: true, setupRequired: false, address: OWNER.address.toLowerCase() });
  });

  await test.step("master password and a checked recovery phrase; no wallet is made until a strategy needs one", async () => {
    await finishFirstRun(page, PASSWORD);
    expect(await api(page, "GET", "/api/wallets")).toEqual([]);
  });

  await test.step("the default pricing policy of new strategies is stored on the server", async () => {
    await goToSettingsPage(page, "buying");
    const pricing = page.getByRole("region", { name: t("settings.pricing.title") });
    const choose = pricing.getByRole("combobox", { name: t("settings.pricing.defaultLabel") });
    await expect(choose).toContainText(t("strategies.policy.ANY_TIME_DEX.name"));
    await choose.click();
    await page.getByRole("option", { name: t("strategies.policy.STRICT_MARKET_HOURS.name"), exact: true }).click();
    await expect(page.getByText(t("settings.pricing.saved"))).toBeVisible();
    expect(await api(page, "GET", "/api/settings")).toMatchObject({ defaultPricingPolicy: "STRICT_MARKET_HOURS" });
    // The preview asks the server which strategies the policy would change; there is none that buys stocks yet.
    await pricing.getByRole("button", { name: t("settings.pricing.apply") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.pricing.dialog.title") });
    await expect(dialog.getByText(t("settings.pricing.dialog.none"))).toBeVisible();
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    // Back to the default the rest of the flow expects.
    await choose.click();
    await page.getByRole("option", { name: t("strategies.policy.ANY_TIME_DEX.name"), exact: true }).click();
    await expect(choose).toContainText(t("strategies.policy.ANY_TIME_DEX.name"));
    expect(await api(page, "GET", "/api/settings")).toMatchObject({ defaultPricingPolicy: "ANY_TIME_DEX" });
  });

  await test.step("a basket on the simulator chain", async () => {
    await goTo(page, "strategies");
    await page
      .getByRole("navigation", { name: t("strategies.nav.label") })
      .getByRole("link", { name: t("strategies.nav.baskets") })
      .click();
    await page
      .getByRole("button", { name: t("baskets.page.newBasket") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill(BASKET);
    // The simulator is a test network: folded away under the main networks.
    await dialog.getByRole("button", { name: t("baskets.dialog.testNetworks") }).click();
    await dialog.getByRole("radio", { name: "Simulator" }).click();
    await pickToken(page, basketRow(dialog, 1), "mBTC");
    await pickToken(page, basketRow(dialog, 2), "mETH");
    await dialog.getByRole("button", { name: t("baskets.dialog.create") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("button", { name: t("baskets.card.edit", { name: BASKET }) })).toBeVisible();
  });

  await test.step("a paper strategy with its own address, saved paused, then switched on", async () => {
    await page
      .getByRole("navigation", { name: t("strategies.nav.label") })
      .getByRole("link", { name: t("strategies.nav.strategies") })
      .click();
    await page
      .getByRole("button", { name: t("home.brief.newStrategy") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill(STRATEGY);
    await chooseStrategySection(dialog, "source");
    await expect(dialog.getByRole("combobox", { name: t("strategies.source.network") })).toHaveText("Simulator");
    // The simulator's stablecoin pays for buys unless changed.
    await expect(dialog.getByRole("toolbar", { name: t("strategies.trigger.stablecoins") }).getByRole("button", { name: "mUSD" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // New strategies start paused: the switch is off and is left off.
    await expect(dialog.getByRole("switch", { name: t("strategies.fields.startCollecting") })).not.toBeChecked();
    await chooseStrategySection(dialog, "allocation");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: BASKET }).click();
    // No address book on the simulator: the bought tokens stay in the strategy's wallet.
    await chooseStrategySection(dialog, "destination");
    await dialog
      .getByRole("radiogroup", { name: t("strategies.destination.aria") })
      .getByRole("radio", { name: t("strategies.destination.holdShort") })
      .click();
    await createStrategy(dialog);
    const saved = page.getByRole("dialog", { name: STRATEGY });
    await expect(saved.getByRole("switch", { name: t("home.brief.start", { name: STRATEGY }) })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(saved).toBeHidden();

    await page.getByRole("switch", { name: t("home.brief.start", { name: STRATEGY }) }).click();
    await expect(page.getByRole("switch", { name: t("home.brief.pause", { name: STRATEGY }) })).toBeChecked();
    expect((await strategyNamed(page, STRATEGY)).enabled).toBe(true);

    // Its address is the phrase's account at index 1: index 0 is never handed to a strategy.
    const { walletId } = await strategyNamed(page, STRATEGY);
    expect((await api<Wallet[]>(page, "GET", "/api/wallets")).map((w) => [w.id, w.derivationPath])).toEqual([[walletId, "m/44'/60'/0'/0/1"]]);
  });

  const executions = async () => {
    const strategy = await strategyNamed(page, STRATEGY);
    return (await api<{ items: Execution[] }>(page, "GET", `/api/executions?strategyId=${strategy.id}`)).items;
  };
  /** What a set of buys spent and how they ended; the basket's two tokens may take one buy each. */
  const outcome = (list: Execution[]) => ({
    spent: list.reduce((sum, e) => sum + BigInt(e.amountIn), 0n).toString(),
    statuses: [...new Set(list.map((e) => `${e.kind} ${e.mode} ${e.status}`))],
  });

  await test.step("a deposit is bought in paper mode and shows in Activity", async () => {
    const { walletId } = await strategyNamed(page, STRATEGY);
    // The strategy's new address holds no gas yet: without some MOCK the buy would wait for network fees.
    await api(page, "POST", "/api/deposits/simulate", { walletId, asset: "native", amount: (10n ** 18n).toString() });
    await simulateDeposit(page, walletId, 100);
    await expect.poll(async () => outcome(await executions()), { timeout: 20_000 }).toEqual({ spent: "100000000", statuses: ["auto_buy paper confirmed"] });
    for (const e of await executions()) expect(e.assetIn).toBe(MOCK_USD);

    await goTo(page, "activity");
    const batches = page.locator("main [data-feed-row^=batch]").filter({ hasText: STRATEGY });
    await expect(batches).toHaveCount(1);
    const batchRow = batches.first().locator("> div > button");
    await batchRow.click();
    const trace = batches.first().getByRole("region");
    await expect(trace.getByRole("heading", { name: t("activity.trace.funded") })).toBeVisible();
    await expect(trace.getByText("100 mUSD").first()).toBeVisible();
    await expect(trace.getByRole("heading", { name: t("activity.trace.batch") })).toBeVisible();
    await expect(trace.getByRole("heading", { name: t("activity.trace.buysTitle") })).toBeVisible();
    await expect(trace.getByText(t("activity.trace.health.completed"), { exact: true }).first()).toBeVisible();
    await expect(trace.getByText(t("status.execution.failed"), { exact: true })).toHaveCount(0);
    await batchRow.click();
    await expect(trace).toBeHidden();
  });

  await test.step("with the emergency stop on, a new deposit waits in the pot", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("killSwitch.stopConfirm") })
      .click();
    const banner = page.getByRole("alert").filter({ has: page.getByText(t("killSwitch.bannerTitle"), { exact: true }) });
    await expect(banner).toBeVisible();

    const before = (await executions()).map((e) => e.id);
    const { walletId } = await strategyNamed(page, STRATEGY);
    await simulateDeposit(page, walletId, 50);
    // The deposit is counted into the pot, and the pot stays there: no buy while stopped.
    await expect.poll(async () => (await strategyNamed(page, STRATEGY)).state.potUsd, { timeout: 20_000 }).toBe(50);
    expect((await executions()).map((e) => e.id)).toEqual(before);
    // In Activity it is a bare deposit, with no buys after it.
    const depositRow = page.locator("main [data-feed-row^=deposit]").filter({ hasText: "+50 mUSD" });
    await expect(depositRow).toBeVisible();
    await expect(page.locator("main [data-feed-row^=batch]").filter({ hasText: STRATEGY })).toHaveCount(1);

    // Resuming spends it: the stop was the only thing holding it back.
    await banner.getByRole("button", { name: t("killSwitch.resume") }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("killSwitch.resumeConfirm") })
      .click();
    await expect(banner).toBeHidden();
    const added = async () => (await executions()).filter((e) => !before.includes(e.id));
    await expect.poll(async () => outcome(await added()), { timeout: 20_000 }).toEqual({ spent: "50000000", statuses: ["auto_buy paper confirmed"] });
  });

  await test.step("lock, then unlock with the master password", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("account.lockVault") }).click();
    await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeVisible();
    await page.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: t("auth.vault.unlock"), exact: true }).click();
    await expectCurrentPage(page, "activity");
  });

  await test.step("after sign-out no protected page or API answers", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("account.signOut") }).click();
    await expect(page.getByRole("heading", { name: t("auth.signIn.title") })).toBeVisible();
    for (const path of ["/", "/strategies", "/wallets", "/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: t("auth.signIn.title") })).toBeVisible();
      await expect(page.getByRole("navigation", { name: t("nav.main") })).toHaveCount(0);
    }
    for (const path of ["/api/strategies", "/api/wallets", "/api/vault", "/api/settings"]) expect((await page.request.get(path)).status(), path).toBe(401);
  });
});

test("a wallet that signs with another key is refused, even with the owner's address", async ({ page, consoleGuard }) => {
  await installWallet(page, IMPOSTOR);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: t("auth.signIn.title") })).toBeVisible();
  consoleGuard.allow(/status of 401/);
  await page.getByRole("button", { name: IMPOSTOR.name }).click();
  await expect(page.getByRole("alert").filter({ hasText: t("auth.signIn.errorTitle.generic") })).toBeVisible();
  expect(await api(page, "GET", "/api/auth/session")).toMatchObject({ authenticated: false });
});

test("a second wallet without the setup code is not an owner", async ({ page, consoleGuard }) => {
  await installWallet(page, STRANGER);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: t("auth.signIn.title") })).toBeVisible();
  // There is an owner now, so the screen no longer asks for a setup code.
  await expect(page.getByRole("textbox", { name: t("auth.signIn.setupCode") })).toHaveCount(0);
  consoleGuard.allow(/status of 401/);
  await page.getByRole("button", { name: STRANGER.name }).click();
  const refusal = page.getByRole("alert").filter({ hasText: t("auth.signIn.errorTitle.notOwner") });
  await expect(refusal).toContainText(t("auth.walletErrors.notOwner"));
  expect(await api(page, "GET", "/api/auth/session")).toMatchObject({ authenticated: false });
});
