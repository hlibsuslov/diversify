import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

const estimate = (seconds: string) => t("settings.advancedForm.estimate", { time: seconds });

// The mock keeps its state in the page: move between pages through the app, never reload.
test("deposits: confirmations show a predicted wait, a wrong value is refused, and the saved values stay", async ({ page }) => {
  await page.goto("/settings/deposits");
  const confirmations = page.locator("#confirmations");
  const deposits = page.getByRole("region", { name: t("settings.form.depositsTitle") });
  const bar = page.getByRole("region", { name: t("settings.form.unsaved") });
  const eth = confirmations.getByRole("textbox", { name: t("settings.form.confirmationsFor", { chain: "Ethereum" }) });
  const ethEstimate = confirmations.getByTestId("estimate-ethereum");
  const age = deposits.getByRole("textbox", { name: t("settings.form.ignoreOlder") });
  const unit = deposits.getByRole("combobox", { name: t("settings.advancedForm.ageUnit") });

  await test.step("main networks, test networks and the simulator are apart, each with its own wait", async () => {
    for (const group of ["groupMain", "groupTest", "groupSim"] as const) {
      await expect(confirmations.getByRole("heading", { name: t(`settings.advancedForm.${group}`) })).toBeVisible();
    }
    await expect(eth).toHaveValue("12");
    await expect(ethEstimate).toHaveText(estimate(`${tPlural("settings.advancedForm.units.minute", 2)} ${tPlural("settings.advancedForm.units.second", 24)}`));
    // BNB Smart Chain has its own block time, not Ethereum's.
    await expect(confirmations.getByTestId("estimate-bsc")).toHaveText(estimate(tPlural("settings.advancedForm.units.second", 7)));
    // Solana picks a level instead of a block count; the simulator has nothing to wait for.
    const solana = confirmations.getByRole("radiogroup", { name: t("settings.advancedForm.levelFor", { chain: "Solana" }), exact: true });
    await expect(solana.getByRole("radio", { name: t("settings.advancedForm.levelConfirmed") })).toBeChecked();
    await expect(confirmations).toContainText(t("settings.advancedForm.simulatorValue"));
    await expect(bar).toBeHidden();
  });

  await test.step("the estimate follows the number, and the saved one is named", async () => {
    await confirmations.getByRole("button", { name: t("settings.advancedForm.more", { chain: "Ethereum" }) }).click();
    await expect(eth).toHaveValue("13");
    await expect(ethEstimate).toHaveText(estimate(`${tPlural("settings.advancedForm.units.minute", 2)} ${tPlural("settings.advancedForm.units.second", 36)}`));
    await expect(confirmations).toContainText(t("settings.advancedForm.savedValue", { value: tPlural("settings.advancedForm.confirmationsCount", 12) }));
    await eth.fill("4");
    await expect(ethEstimate).toHaveText(estimate(tPlural("settings.advancedForm.units.second", 48)));
    await eth.fill("0");
    await expect(ethEstimate).toHaveText(t("settings.advancedForm.inBlock"));
    await expect(bar).toBeVisible();
  });

  await test.step("a number out of range, or one the server would not keep, is refused with focus on it", async () => {
    await eth.fill("201");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(confirmations.getByText(t("settings.advancedForm.rangeError"))).toBeVisible();
    await expect(eth).toBeFocused();
    await eth.fill("3");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(confirmations.getByText(t("settings.advancedForm.replacedError", { chain: "Ethereum", value: "3", fallback: 12 }))).toBeVisible();
    await eth.fill("4");
  });

  await test.step("the deposit age is shown in a readable unit; switching the unit alone changes nothing", async () => {
    await page.getByRole("button", { name: t("settings.form.discard") }).click();
    await expect(bar).toBeHidden();
    // 900 seconds is 15 minutes; hours and days can't hold it exactly.
    await expect(age).toHaveValue("15");
    await expect(unit).toHaveText(t("settings.advancedForm.unitNames.minute"));
    await unit.click();
    await expect(page.getByRole("option", { name: t("settings.advancedForm.unitNames.hour") })).toBeDisabled();
    await page.getByRole("option", { name: t("settings.advancedForm.unitNames.second") }).click();
    await expect(age).toHaveValue("900");
    await expect(bar).toBeHidden();
  });

  await test.step("a fraction or less than a minute is refused", async () => {
    await age.fill("59");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(deposits.getByText(t("settings.advancedForm.ageBelowMin"))).toBeVisible();
    await expect(age).toBeFocused();
    await age.fill("1.5");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(deposits.getByText(t("settings.advancedForm.ageNotWhole"))).toBeVisible();
  });

  await test.step("24 hours converts to exactly 1 day and saves with the confirmations", async () => {
    await age.fill("86400");
    await unit.click();
    await page.getByRole("option", { name: t("settings.advancedForm.unitNames.day") }).click();
    await expect(age).toHaveValue("1");
    await expect(deposits.getByTestId("age-readout")).toHaveText(
      t("settings.advancedForm.ageEquals", {
        period: tPlural("settings.advancedForm.units.day", 1),
        seconds: tPlural("settings.advancedForm.units.second", 86_400),
      }),
    );
    await eth.fill("4");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
    await expect(bar).toBeHidden();
  });

  await test.step("the saved values come back after leaving the page", async () => {
    const nav = page.getByRole("navigation", { name: t("settings.nav.label") });
    await nav.getByRole("link", { name: t("settings.shell.pages.trading") }).click();
    await expect(page).toHaveURL(/\/settings\/trading$/);
    await nav.getByRole("link", { name: t("settings.shell.pages.deposits") }).click();
    await expect(eth).toHaveValue("4");
    await expect(age).toHaveValue("1");
    await expect(unit).toHaveText(t("settings.advancedForm.unitNames.day"));
  });
});

test("deposits: Solana's level keeps the saved number when it already means that level", async ({ page }) => {
  await page.goto("/settings/deposits");
  const solana = page.getByRole("radiogroup", { name: t("settings.advancedForm.levelFor", { chain: "Solana" }), exact: true });
  const bar = page.getByRole("region", { name: t("settings.form.unsaved") });
  await solana.getByRole("radio", { name: t("settings.advancedForm.levelFinalized") }).click();
  await expect(page.getByTestId("estimate-solana")).toHaveText(
    t("settings.advancedForm.finalizedHelp", { time: tPlural("settings.advancedForm.units.second", 13) }),
  );
  await expect(bar).toBeVisible();
  await solana.getByRole("radio", { name: t("settings.advancedForm.levelConfirmed") }).click();
  await expect(bar).toBeHidden();
});

test("deposits: the deposit simulation names the strategies that may react and says buys stay paper", async ({ page }) => {
  await page.goto("/settings/deposits");
  const tools = page.getByRole("region", { name: new RegExp(`^${t("settings.testTools")}`) });
  await expect(tools).toContainText(t("settings.advancedForm.testBadge"));
  await tools.getByRole("button", { name: t("activity.sim.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("activity.sim.title") });
  await expect(dialog).toContainText(t("activity.sim.alertTitle"));
  await expect(dialog).toContainText(t("activity.sim.alertPaper"));
  await dialog.getByRole("combobox", { name: t("strategies.source.wallet") }).click();
  await page.getByRole("option").first().click();
  await expect(dialog.getByTestId("sim-strategies")).toBeVisible();
  await dialog.getByRole("button", { name: t("common.cancel") }).click();
  await expect(dialog).toBeHidden();
});
