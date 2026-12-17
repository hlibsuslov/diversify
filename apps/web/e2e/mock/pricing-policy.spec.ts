import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";

// A strategy that buys tokenized stocks picks one pricing policy for them, in its advanced settings, with a plain explanation each.

const STRATEGY = "Daily stocks and blue chips";
const POLICIES = ["STRICT_MARKET_HOURS", "EXTENDED_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED", "ANY_TIME_DEX"] as const;

test("the stock pricing policy: four choices, each explained, the saved one is kept, and all but the strict one need a premium limit", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: STRATEGY, exact: true }).click();
  const strategy = page.getByRole("dialog", { name: STRATEGY });
  await strategy.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await strategy.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.title")}`) }).click();
  await strategy.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.stocks")}`) }).click();

  const policy = strategy.getByRole("combobox", { name: t("strategies.costs.policy") });
  // The strategy was saved with the older rule "US market hours only": it reads as the strict policy, with its explanation.
  await expect(policy).toContainText(t("strategies.policy.STRICT_MARKET_HOURS.name"));
  await expect(strategy.getByText(t("strategies.policy.STRICT_MARKET_HOURS.help"))).toBeVisible();

  await test.step("every policy is offered with its name", async () => {
    await policy.click();
    for (const p of POLICIES) await expect(page.getByRole("option", { name: t(`strategies.policy.${p}.name`) })).toBeVisible();
    await page.getByRole("option", { name: t("strategies.policy.ADAPTIVE.name") }).click();
    await expect(policy).toContainText(t("strategies.policy.ADAPTIVE.name"));
    await expect(strategy.getByText(t("strategies.policy.ADAPTIVE.help"))).toBeVisible();
  });

  await test.step("extended hours says what happens without a price source for them", async () => {
    await policy.click();
    await page.getByRole("option", { name: t("strategies.policy.EXTENDED_HOURS.name") }).click();
    await expect(strategy.getByText(t("strategies.policy.extendedNote"))).toBeVisible();
    await expect(strategy.getByText(t("strategies.policy.EXTENDED_HOURS.help"))).toBeVisible();
  });

  await test.step("a policy that buys outside the regular session needs a premium limit: no limit, no save", async () => {
    const premium = strategy.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.premium")}`) });
    await premium.fill("");
    await strategy.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(strategy.getByText(t("strategies.errors.premiumNeeded"))).toBeVisible();
    // The strict policy has no such need: a blank limit is allowed again.
    await policy.click();
    await page.getByRole("option", { name: t("strategies.policy.STRICT_MARKET_HOURS.name") }).click();
    await expect(strategy.getByText(t("strategies.errors.premiumNeeded"))).toBeHidden();
  });

  await test.step("a saved choice is kept: the strategy comes back with it", async () => {
    await policy.click();
    await page.getByRole("option", { name: t("strategies.policy.TWENTY_FOUR_SEVEN_VERIFIED.name") }).click();
    await strategy.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.premium")}`) }).fill("1.5");
    await strategy.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: STRATEGY, exact: true }).click();
    const again = page.getByRole("dialog", { name: STRATEGY });
    await again.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await again.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.title")}`) }).click();
    await again.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.stocks")}`) }).click();
    await expect(again.getByRole("combobox", { name: t("strategies.costs.policy") })).toContainText(t("strategies.policy.TWENTY_FOUR_SEVEN_VERIFIED.name"));
    await expect(again.getByText(tPattern("strategies.brief.premium"))).toBeVisible();
  });
});
