import type { Page } from "@playwright/test";
import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's wallets (src/dev/mock-data.ts): four that strategies use, "Spare address" that none uses but holds
// USDC, an empty index-0 address of the kind older versions made at setup, and a watch-only one.
const SPARE = "Spare address";
const EMPTY_INDEX_0 = "BNB Smart Chain deposits";
const MAIN = { label: "Main deposits", strategies: "Weekly rotation from ETH and USDC · Forward blue chips to cold storage" };
const MIX = "Daily stocks and blue chips";

const group = (page: Page, key: "strategies" | "unassigned" | "watch") => page.getByRole("region", { name: t(`wallets.groups.${key}`) });
/** A card in a group, found by its title. */
const card = (page: Page, key: "strategies" | "unassigned" | "watch", title: string) =>
  group(page, key)
    .locator("[data-slot=card]")
    .filter({ has: page.locator("[data-slot=card-title]", { hasText: title }) });
const firstForm = (message: string) => message.split(" | ")[0]!;

test("the Wallets page groups wallets by strategy, then the unassigned ones, then watch-only", async ({ page }) => {
  await page.goto("/wallets");

  await test.step("a strategy's wallet is named after the strategies that take deposits there", async () => {
    const main = card(page, "strategies", MAIN.strategies);
    await expect(main).toBeVisible();
    await expect(main.getByText(t("wallets.card.walletLabel", { label: MAIN.label }))).toBeVisible();
    await expect(card(page, "strategies", "Daily BNB DeFi")).toBeVisible();
    await expect(card(page, "strategies", "Solana majors at $20")).toBeVisible();
    await expect(card(page, "strategies", MIX)).toBeVisible();
  });

  await test.step("a wallet no strategy uses is unassigned, with what it holds", async () => {
    const spare = card(page, "unassigned", SPARE);
    await expect(spare).toBeVisible();
    await expect(spare.getByText("USDC")).toBeVisible();
    await expect(spare.getByRole("button", { name: t("wallets.card.sweepAria", { label: SPARE }) })).toBeVisible();
    await expect(spare.getByRole("button", { name: t("wallets.card.attachAria", { label: SPARE }) })).toBeVisible();
    await expect(card(page, "watch", "Cold storage (watch)")).toBeVisible();
  });

  await test.step("groups come in order: strategies, unassigned, watch-only", async () => {
    const tops = await Promise.all(["strategies", "unassigned", "watch"].map(async (key) => (await group(page, key as "watch").boundingBox())!.y));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });

  await test.step("an empty index-0 address that never received anything stays hidden until asked for", async () => {
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toHaveCount(0);
    const showEmpty = group(page, "unassigned").getByRole("switch", { name: firstForm(t("wallets.groups.showEmpty", { count: 1 })) });
    await showEmpty.click();
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toBeVisible();
    await showEmpty.click();
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toHaveCount(0);
  });
});

test("sweep opens Send from the unassigned wallet with a strategy wallet picked as the destination", async ({ page }) => {
  await page.goto("/wallets");
  await card(page, "unassigned", SPARE)
    .getByRole("button", { name: t("wallets.card.sweepAria", { label: SPARE }) })
    .click();

  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: SPARE }) });
  await expect(dialog.getByText(t("wallets.transfer.sweepNote"))).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: t("wallets.transfer.what") }).getByRole("radio", { name: /USDC/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // Among your own wallets only those strategies use are offered, and the first is picked; saved addresses stay.
  const own = dialog.getByRole("list", { name: t("wallets.transfer.ownWallets") }).getByRole("radio");
  await expect(own).toHaveCount(2);
  await expect(own.filter({ hasText: MAIN.label })).toHaveAttribute("aria-checked", "true");
  await expect(own.filter({ hasText: MIX })).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio")).toHaveCount(2);

  // The pick can be changed like any destination.
  await own.filter({ hasText: MIX }).click();
  await expect(own.filter({ hasText: MIX })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("textbox", { name: t("wallets.withdraw.amount") }).fill("240.5");
  await dialog.getByRole("button", { name: t("wallets.transfer.review") }).click();
  await expect(dialog).toContainText(`${MIX} · ${t("wallets.transfer.yourWallet")}`);
});

test("attach: a strategy with history keeps its address; a new strategy can start on the unassigned one", async ({ page }) => {
  await page.goto("/wallets");

  await test.step("an existing strategy that already traded is refused, and the dialog says why", async () => {
    await card(page, "unassigned", SPARE)
      .getByRole("button", { name: t("wallets.card.attachAria", { label: SPARE }) })
      .click();
    const dialog = page.getByRole("dialog", { name: t("wallets.attach.title", { label: SPARE }) });
    const strategies = dialog.getByRole("radiogroup", { name: t("wallets.attach.strategy") });
    // Only the strategies on the wallet's own network.
    await expect(strategies.getByRole("radio")).toHaveCount(3);
    await expect(strategies.getByRole("radio", { name: new RegExp(`^${MIX}`) })).toBeVisible();
    await strategies.getByRole("radio", { name: new RegExp(`^${MIX}`) }).click();
    await dialog.getByRole("button", { name: t("wallets.attach.submit") }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("link", { name: t("wallets.attach.newStrategy") }).click();
  });

  await test.step("the new strategy opens on the unassigned address and takes it", async () => {
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await expect(dialog.getByRole("combobox", { name: t("strategies.source.wallet") })).toHaveText(SPARE);
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E on the spare address");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: "DeFi core" }).click();
    await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("back on Wallets, the address is a strategy's and no longer unassigned", async () => {
    // In-app navigation: a reload would start the dev mock over.
    await goTo(page, "wallets");
    await expect(card(page, "strategies", "E2E on the spare address").getByText(t("wallets.card.walletLabel", { label: SPARE }))).toBeVisible();
    await expect(card(page, "unassigned", SPARE)).toHaveCount(0);
  });
});
