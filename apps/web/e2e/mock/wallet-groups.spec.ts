import type { Page } from "@playwright/test";
import { chooseStrategySection, createStrategy, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's wallets (src/dev/mock-data.ts): four that strategies use, "Spare address" that is free and holds
// USDC, an empty index-0 address of the kind older versions made at setup, and a watch-only one.
const SPARE = "Spare address";
const EMPTY_INDEX_0 = "BNB Smart Chain deposits";
const MAIN = { label: "Main deposits", strategies: "Weekly rotation from ETH and USDC · Forward blue chips to cold storage" };
const MIX = "Daily stocks and blue chips";
const CONTROL = { label: "Cold storage (watch)" };

const group = (page: Page, key: "strategies" | "free" | "unassigned" | "watch") => page.getByRole("region", { name: t(`wallets.groups.${key}`) });
/** A card in a group, found by the wallet's name (its title). */
const card = (page: Page, key: "strategies" | "free" | "unassigned" | "watch", title: string) =>
  group(page, key)
    .locator("[data-slot=card]")
    .filter({ has: page.locator("[data-slot=card-title]", { hasText: title }) });
const firstForm = (message: string) => message.split(" | ")[0]!;

test("the Wallets page groups wallets by strategy, then the free ones, the unassigned, then watch-only", async ({ page }) => {
  await page.goto("/wallets");

  await test.step("a strategy's wallet is named for itself and lists the strategies that take deposits there", async () => {
    const main = card(page, "strategies", MAIN.label);
    await expect(main).toBeVisible();
    await expect(main.getByText(t("wallets.card.roleShared"), { exact: true })).toBeVisible();
    await expect(card(page, "strategies", "BSC deposits").getByText(t("wallets.card.roleStrategy"), { exact: true })).toBeVisible();
    await expect(main).toContainText(`${t("wallets.card.strategies")}: ${MAIN.strategies}`);
    await expect(card(page, "strategies", "BSC deposits")).toContainText("Daily BNB DeFi");
    await expect(card(page, "strategies", "Solana deposits")).toContainText("Solana majors at $20");
    await expect(card(page, "strategies", MIX)).toBeVisible();
  });

  await test.step("a wallet no strategy uses is free, with what it holds, and can be attached to a strategy", async () => {
    const spare = card(page, "free", SPARE);
    await expect(spare).toBeVisible();
    await expect(spare.getByText(t("wallets.card.roleFree"), { exact: true })).toBeVisible();
    await expect(spare.getByText("USDC")).toBeVisible();
    await expect(spare.getByText(t("wallets.card.freeMoneyNote"))).toBeVisible();
    await expect(spare.getByRole("button", { name: t("wallets.card.attachAria", { label: SPARE }) })).toBeVisible();
    const watch = card(page, "watch", CONTROL.label);
    await expect(watch).toBeVisible();
    // No key here, so nothing to send or receive: only the menu.
    await expect(watch.getByRole("button", { name: t("wallets.card.sendAria", { label: CONTROL.label }) })).toHaveCount(0);
    await expect(watch.getByRole("button", { name: t("wallets.card.actions", { label: CONTROL.label }) })).toBeVisible();
  });

  await test.step("groups come in order: strategies, free, unassigned, watch-only", async () => {
    const tops = await Promise.all(["strategies", "free", "unassigned", "watch"].map(async (key) => (await group(page, key as "watch").boundingBox())!.y));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
  });

  await test.step("an empty index-0 address that never received anything stays hidden until asked for", async () => {
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toHaveCount(0);
    // The number beside the heading is the number of cards under it.
    const counted = async () =>
      expect(group(page, "unassigned").getByRole("heading", { level: 3 })).toContainText(
        String(await group(page, "unassigned").locator("[data-slot=card]").count()),
      );
    await counted();
    const showEmpty = group(page, "unassigned").getByRole("switch", { name: firstForm(t("wallets.groups.showEmpty", { count: 1 })) });
    await showEmpty.click();
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toBeVisible();
    await counted();
    await showEmpty.click();
    await expect(card(page, "unassigned", EMPTY_INDEX_0)).toHaveCount(0);
  });
});

test("the wallet hierarchy groups key sources and networks, and links to the existing wallet card", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/wallets");
  const tree = page.getByRole("region", { name: t("wallets.tree.title"), exact: true });
  const seed = tree.locator("details").filter({ has: page.getByText(t("wallets.card.sourceSeed"), { exact: true }) });
  const jump = seed.getByRole("link", { name: t("wallets.tree.open", { wallet: MAIN.label }) });
  await expect(seed.getByText("Ethereum", { exact: true })).toBeVisible();
  await expect(jump.locator("xpath=ancestor::li[1]").getByText("m/44'/60'/0'/0/0", { exact: true })).toBeVisible();
  await expect(seed.getByText("m/44'/501'/0'/0'", { exact: true })).toBeVisible();
  await expect(seed.getByText("Weekly rotation from ETH and USDC", { exact: true })).toBeVisible();
  const solanaIcon = tree.getByRole("group", { name: "Solana", exact: true }).locator("legend svg");
  const paintSources = await solanaIcon.locator('path[fill^="url(#"]').evaluateAll((paths) =>
    paths.map((path) => {
      const id = path.getAttribute("fill")?.match(/^url\(#(.+)\)$/)?.[1];
      const gradient = id ? document.getElementById(id) : null;
      return gradient !== null && gradient.closest("svg") === path.closest("svg");
    }),
  );
  expect(paintSources).toEqual([true, true, true]);
  const watch = tree.getByText(t("wallets.tree.watch"), { exact: true });
  await expect(tree.getByText(CONTROL.label, { exact: true })).toBeHidden();
  await watch.click();
  await expect(tree.getByText(CONTROL.label, { exact: true })).toBeVisible();
  expect(await tree.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

  const main = card(page, "strategies", MAIN.label);
  const id = await main.getAttribute("id");
  expect(id).toBeTruthy();
  await expect(jump).toHaveAttribute("href", `#${id}`);
  await jump.press("Enter");
  await expect(main).toBeInViewport();
});

test("changing the network's primary return wallet updates the hierarchy and leaves strategy deposits assigned", async ({ page }) => {
  await page.goto("/wallets");
  const tree = page.getByRole("region", { name: t("wallets.tree.title"), exact: true });
  const ethereum = tree.getByRole("group", { name: "Ethereum", exact: true });
  const main = tree.getByRole("link", { name: t("wallets.tree.open", { wallet: MAIN.label }) });
  const spare = tree.getByRole("link", { name: t("wallets.tree.open", { wallet: SPARE }) });
  const primary = t("wallets.tree.primaryReturns");
  const deposits = t("wallets.tree.strategyDeposits");

  async function setPrimary(wallet: string, group: "strategies" | "free") {
    await card(page, group, wallet)
      .getByRole("button", { name: t("wallets.card.actions", { label: wallet }) })
      .click();
    await page.getByRole("menuitem", { name: t("wallets.card.setPrimary") }).click();
  }

  await expect(ethereum.getByText(t("wallets.tree.primaryNotSet"), { exact: true })).toBeVisible();
  await expect(main.getByText(deposits, { exact: true })).toBeVisible();
  await expect(spare.getByText(deposits, { exact: true })).toHaveCount(0);
  await setPrimary(MAIN.label, "strategies");
  await expect(main.getByText(primary, { exact: true })).toBeVisible();
  await expect(ethereum.getByText(MAIN.label, { exact: true })).toBeVisible();

  await setPrimary(SPARE, "free");
  await expect(spare.getByText(primary, { exact: true })).toBeVisible();
  await expect(ethereum.getByText(SPARE, { exact: true })).toBeVisible();
  await expect(main.getByText(primary, { exact: true })).toHaveCount(0);
  await expect(main.getByText(deposits, { exact: true })).toBeVisible();
  await expect(spare.getByText(deposits, { exact: true })).toHaveCount(0);
  await expect(spare.getByText(t("wallets.card.roleUnassigned"), { exact: true })).toBeVisible();
});

test("a strategy wallet groups technical details and gives the full address its own actions", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/wallets");
  const wallet = card(page, "strategies", "Solana deposits");
  const details = wallet.getByRole("button", { name: t("wallets.card.technical") });
  const panel = wallet.locator(`[id="${await details.getAttribute("aria-controls")}"]`);
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await details.press("Enter");
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();
  await expect(panel.getByRole("link", { name: t("explorer.openAddress") })).toHaveAttribute("href", /solscan\.io\/account\//);

  const source = panel.getByText(t("wallets.card.keyLabel"), { exact: true });
  const path = panel.getByText(t("wallets.card.pathLabel"), { exact: true });
  const positions = () =>
    source.or(path).evaluateAll((nodes) =>
      nodes.map((node) => {
        const { x, y } = node.getBoundingClientRect();
        return { x, y };
      }),
    );
  const [desktopSource, desktopPath] = await positions();
  expect(desktopPath!.y).toBe(desktopSource!.y);
  expect(desktopPath!.x).toBeGreaterThan(desktopSource!.x);

  await page.setViewportSize({ width: 360, height: 740 });
  const [mobileSource, mobilePath] = await positions();
  expect(mobilePath!.y).toBeGreaterThan(mobileSource!.y);
  expect(await panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  await panel.getByRole("button", { name: t("wallets.card.reveal") }).click();
  const reveal = page.getByRole("dialog", { name: t("wallets.reveal.title") });
  await expect(reveal).toBeVisible();
  await expect(reveal.getByLabel(t("auth.vault.masterPassword"))).toBeVisible();
  await expect(reveal.getByRole("button", { name: t("wallets.reveal.show"), exact: true })).toBeDisabled();
  await expect(reveal.getByLabel(t("wallets.reveal.keyLabel"), { exact: true })).toHaveCount(0);
});

test("Send all from a free wallet lines up what it holds and offers strategy wallets, with nothing picked for the owner", async ({ page }) => {
  await page.goto("/wallets");
  await card(page, "free", SPARE)
    .getByRole("button", { name: t("wallets.card.actions", { label: SPARE }) })
    .click();
  await page.getByRole("menuitem", { name: t("wallets.card.sendAll") }).click();

  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: SPARE }) });
  await expect(dialog.getByText(t("wallets.transfer.sweepNote"))).toBeVisible();
  // Everything it holds is lined up: the USDC, at its full balance.
  await expect(dialog.getByRole("radio", { name: t("wallets.transfer.modeAll"), exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(dialog).toContainText(t("wallets.transfer.rowReady"));
  await dialog.getByRole("button", { name: t("wallets.transfer.next"), exact: true }).click();

  // Among your own wallets only those strategies use are offered; saved addresses stay. None is picked until the owner does.
  const own = dialog.getByRole("list", { name: t("wallets.transfer.ownWallets") }).getByRole("radio");
  await expect(own).toHaveCount(3);
  await expect(own.filter({ hasText: MAIN.label })).toHaveAttribute("aria-checked", "false");
  await expect(own.filter({ hasText: MIX })).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("button", { name: t("wallets.transfer.review"), exact: true })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: t("wallets.transfer.anotherAddress") })).toHaveCount(0);

  await own.filter({ hasText: MIX }).click();
  await expect(own.filter({ hasText: MIX })).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: t("wallets.transfer.review"), exact: true }).click();
  await expect(dialog.getByRole("definition").nth(1)).toContainText(MIX);
  await expect(dialog.getByRole("definition").nth(1)).toContainText(t("wallets.transfer.yourWallet"));
  await expect(dialog).toContainText("240.5 USDC");
});

test("the Manage menu: set as primary, view history, rename, pause, technical details", async ({ page }) => {
  await page.goto("/wallets");
  const spare = card(page, "free", SPARE);
  const manage = spare.getByRole("button", { name: t("wallets.card.actions", { label: SPARE }) });

  await test.step("Technical details start folded; the key, the path and the gas are behind them", async () => {
    const details = spare.getByRole("button", { name: t("wallets.card.technical") });
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(spare.getByText("m/44'/60'/0'/0/2", { exact: true })).toHaveCount(0);
    await manage.click();
    await page.getByRole("menuitem", { name: t("wallets.card.technical") }).click();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(spare.getByText("m/44'/60'/0'/0/2", { exact: true })).toBeVisible();
    await expect(spare.getByText(t("wallets.card.sourceSeed"), { exact: true })).toBeVisible();
    await expect(spare.getByRole("button", { name: t("wallets.card.reveal") })).toBeVisible();
    // The gas figures say what they are measured against, and how they are made is one link away.
    await expect(spare).toContainText(t("wallets.gas.reserve", { amount: "0.005 ETH" }));
    await expect(spare.getByRole("link", { name: t("help.learnMore") })).toHaveAttribute("href", "/help/gas");
  });

  await test.step("rename changes the wallet's name everywhere", async () => {
    await manage.click();
    await page.getByRole("menuitem", { name: t("wallets.card.rename") }).click();
    const dialog = page.getByRole("dialog", { name: t("wallets.card.renameTitle") });
    await dialog.getByRole("textbox", { name: t("wallets.card.renameLabel") }).fill("Parking");
    await dialog.getByRole("button", { name: t("wallets.card.renameSave") }).click();
    await expect(dialog).toBeHidden();
    await expect(card(page, "free", "Parking")).toBeVisible();
  });

  await test.step("pause turns the wallet off, says so and takes it out of the pool; resume turns it back on", async () => {
    const free = card(page, "free", "Parking");
    await free.getByRole("button", { name: t("wallets.card.actions", { label: "Parking" }) }).click();
    await page.getByRole("menuitem", { name: t("wallets.card.pauseWallet") }).click();
    const paused = card(page, "unassigned", "Parking");
    await expect(paused.getByText(t("home.brief.paused"), { exact: true })).toBeVisible();
    await paused.getByRole("button", { name: t("wallets.card.actions", { label: "Parking" }) }).click();
    await page.getByRole("menuitem", { name: t("wallets.card.resumeWallet") }).click();
    await expect(free.getByText(t("wallets.card.statusActive"), { exact: true })).toBeVisible();
  });

  await test.step("set as primary marks it, and the menu stops offering it", async () => {
    await card(page, "free", "Parking")
      .getByRole("button", { name: t("wallets.card.actions", { label: "Parking" }) })
      .click();
    await page.getByRole("menuitem", { name: t("wallets.card.setPrimary") }).click();
    const parking = card(page, "unassigned", "Parking");
    await expect(parking.getByText(t("wallets.card.primary"), { exact: true })).toBeVisible();
    await parking.getByRole("button", { name: t("wallets.card.actions", { label: "Parking" }) }).click();
    await expect(page.getByRole("menuitem", { name: t("wallets.card.setPrimary") })).toHaveCount(0);
    // History: the Activity page, narrowed to this wallet's network.
    await expect(page.getByRole("menuitem", { name: t("wallets.card.viewHistory") })).toHaveAttribute("href", "/activity?chain=ethereum");
  });
});

test("Receive shows the wallet's address and QR; an address no strategy uses says money there is not invested", async ({ page }) => {
  await page.goto("/wallets");
  await card(page, "strategies", MAIN.label)
    .getByRole("button", { name: t("wallets.card.receiveAria", { label: MAIN.label }) })
    .click();
  const dialog = page.getByRole("dialog", { name: t("wallets.receive.dialogTitle", { label: MAIN.label }) });
  await expect(dialog.getByRole("img", { name: t("strategies.deposit.qr", { chain: "Ethereum" }) })).toBeVisible();
  await expect(dialog).toContainText("0x8c3F2a6B9D41e07a5E2cF0b17d9A4E63b5f1A2d7");
  await expect(dialog.getByText(t("wallets.receive.notInvested"))).toHaveCount(0);
  await page.keyboard.press("Escape");

  await card(page, "free", SPARE)
    .getByRole("button", { name: t("wallets.card.receiveAria", { label: SPARE }) })
    .click();
  await expect(
    page.getByRole("dialog", { name: t("wallets.receive.dialogTitle", { label: SPARE }) }).getByText(t("wallets.receive.notInvested")),
  ).toBeVisible();
});

test("attach: a strategy with history keeps its address; a new strategy can start on the free one", async ({ page }) => {
  await page.goto("/wallets");

  await test.step("an existing strategy that already traded is refused, and the dialog says why", async () => {
    await card(page, "free", SPARE)
      .getByRole("button", { name: t("wallets.card.attachAria", { label: SPARE }) })
      .click();
    const dialog = page.getByRole("dialog", { name: t("wallets.attach.title", { label: SPARE }) });
    const strategies = dialog.getByRole("radiogroup", { name: t("wallets.attach.strategy") });
    // Only the strategies on the wallet's own network.
    await expect(strategies.getByRole("radio")).toHaveCount(4);
    await expect(strategies.getByRole("radio", { name: new RegExp(`^${MIX}`) })).toBeVisible();
    await strategies.getByRole("radio", { name: new RegExp(`^${MIX}`) }).click();
    await dialog.getByRole("button", { name: t("wallets.attach.submit") }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("link", { name: t("wallets.attach.newStrategy") }).click();
  });

  await test.step("the new strategy opens on the free address and takes it", async () => {
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E on the spare address");
    await chooseStrategySection(dialog, "source");
    await expect(dialog.getByRole("combobox", { name: t("strategies.source.wallet") })).toContainText(SPARE);
    await chooseStrategySection(dialog, "allocation");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: "DeFi core" }).click();
    // Purchases go to an address the owner picks; this one keeps them in the wallet instead.
    await chooseStrategySection(dialog, "destination");
    await dialog
      .getByRole("radiogroup", { name: t("strategies.destination.aria") })
      .getByRole("radio", { name: t("strategies.destination.holdShort") })
      .click();
    await createStrategy(dialog);
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("back on Wallets, the address is a strategy's and no longer free", async () => {
    // In-app navigation: a reload would start the dev mock over.
    await goTo(page, "wallets");
    await expect(card(page, "strategies", SPARE)).toContainText(`${t("wallets.card.strategies")}: E2E on the spare address`);
    await expect(card(page, "free", SPARE)).toHaveCount(0);
  });
});

test("a strategy with a basket on several chains: its wallet on each chain is listed under it, never offered to empty", async ({ page }) => {
  const LANES = "Gold and Visa across chains";
  await page.goto("/wallets");
  await expect(card(page, "strategies", LANES)).toHaveCount(3);
  await expect(card(page, "unassigned", LANES)).toHaveCount(0);

  const bsc = card(page, "strategies", LANES).filter({ hasText: "BNB Chain" });
  await expect(bsc.getByText(t("wallets.card.roleStrategy"), { exact: true })).toBeVisible();
  await expect(bsc).toContainText(`${t("wallets.card.laneOf")}: ${LANES}`);
  await expect(bsc.getByText(t("wallets.card.unusedNote"))).toHaveCount(0);

  const manage = bsc.getByRole("button", { name: t("wallets.card.actions", { label: LANES }) });
  // It holds the strategy's pot there and what is owed to its other lanes: no Attach, no Send all, not a primary for returns.
  await manage.click();
  await expect(page.getByRole("menuitem", { name: t("wallets.card.rename") })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: t("wallets.card.attach") })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: t("wallets.card.sendAll") })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: t("wallets.card.setPrimary") })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A plain Send stays, and says whose pot it takes from.
  await bsc.getByRole("button", { name: t("wallets.card.sendAria", { label: LANES }) }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: LANES }) });
  await expect(dialog.getByText(t("wallets.transfer.lanePotNote", { name: LANES }))).toBeVisible();
  await expect(dialog.getByText(t("wallets.transfer.sweepNote"))).toHaveCount(0);
});

test("on a phone the address and the attach action are visible before choosing a strategy", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/wallets");
  await card(page, "free", SPARE)
    .getByRole("button", { name: t("wallets.card.attachAria", { label: SPARE }) })
    .click();
  const dialog = page.getByRole("dialog", { name: t("wallets.attach.title", { label: SPARE }) });
  const submit = dialog.getByRole("button", { name: t("wallets.attach.submit"), exact: true });
  await expect(dialog.getByText(t("wallets.attach.desc"))).toBeInViewport();
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("radio").last().click();
  await expect(submit).toBeEnabled();
  await expect(submit).toBeInViewport({ ratio: 1 });
});

test("deposit picker cycles and searches only the current network's strategy wallets", async ({ page }) => {
  await page.goto("/wallets");
  const picker = page.getByRole("button", { name: t("wallets.receive.whichAddress") });
  const qr = page.locator("svg[data-private] path").first();
  await expect(picker).toContainText(MAIN.strategies);
  const initial = await qr.getAttribute("d");
  await page.getByLabel(t("wallets.receive.nextAddress")).click();
  await expect(qr).not.toHaveAttribute("d", initial!);
  await page.getByLabel(t("wallets.receive.previousAddress")).click();
  await expect(qr).toHaveAttribute("d", initial!);
  await picker.click();
  const input = page.getByPlaceholder(t("wallets.receive.searchAddress"));
  await input.fill(SPARE);
  await expect(page.getByText(t("wallets.receive.noMatch"))).toBeVisible();
  await input.fill(MIX);
  await page.getByRole("option", { name: new RegExp(MIX) }).click();
  await expect(picker).toContainText(MIX);
  await expect(qr).not.toHaveAttribute("d", initial!);
});

test("wallet rows remember their layout and expand on a phone", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByLabel(t("wallets.receive.list"), { exact: true }).click();
  await page.reload();
  await page.setViewportSize({ width: 360, height: 800 });
  const main = card(page, "strategies", MAIN.label);
  await main.getByLabel(t("wallets.receive.overview") + " · " + MAIN.label).click();
  await expect(main.getByRole("button", { name: t("wallets.card.technical") })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test("a saved destination selected for Ethereum is reflected in the send action", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByRole("combobox", { name: t("wallets.send.title") + " · Ethereum" }).click();
  await page.getByRole("option", { name: /Exchange deposit/ }).click();
  await page.getByRole("button", { name: t("wallets.send.sendAria", { from: MAIN.label, to: "Exchange deposit", chain: "Ethereum" }) }).click();
  await expect(page.getByRole("dialog")).toHaveAccessibleName(t("wallets.transfer.button"));
});
