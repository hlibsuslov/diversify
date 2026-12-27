import type { Page } from "@playwright/test";
import { openAccountMenu } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The mascot is decoration: its state is read from data-mascot, and the words beside it say the same.
const mark = (page: Page) => page.getByRole("link", { name: t("shell.homeLabel") }).locator("[data-mascot]");
const popUp = (page: Page, text: string) => page.locator("[data-sonner-toast]").filter({ hasText: text });
/** The engine is calm: it passes the time (components/common/mascot-play.ts). */
const CALM = /^vibe/;
/** What the server would push (src/dev/mock.ts). */
const emit = (page: Page, event: object) => page.evaluate((e) => (window as unknown as { __mockEmit: (event: object) => void }).__mockEmit(e), event);

test("mascot: the mark in the top bar shows how the engine is, and still leads Home", async ({ page }) => {
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await expect(mark(page)).toHaveAttribute("aria-hidden", "true");

  await page.goto("/strategies?mock=kill");
  const home = page.getByRole("link", { name: t("shell.homeLabel") });
  await expect(mark(page)).toHaveAttribute("data-mascot", "alarm");
  await expect(home).toHaveAttribute("title", t("killSwitch.bannerTitle"));
  await home.click();
  await expect(page).toHaveURL(/\/(\?.*)?$/);
});

test("mascot: one pop-up follows the buys you started, from the start to how they ended", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: t("strategies.card.more", { name: "Weekly rotation from ETH and USDC" }) }).click();
  await page.getByRole("menuitem", { name: t("strategies.card.spendPot") }).click();
  // The question itself is about money: no mascot there.
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  await expect(question.locator("[data-mascot]")).toHaveCount(0);
  await question.getByRole("button").last().click();

  const started = popUp(page, t("strategies.list.batchStarted"));
  await expect(started.locator("[data-mascot]")).toHaveAttribute("data-mascot", "look");
  await expect(popUp(page, "Bought").locator("[data-mascot]")).toHaveAttribute("data-mascot", /^(glad|happy)$/);
  await expect(started).toHaveCount(0);
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(1);
});

test("mascot: a move that needs the owner is in the mark, and its pop-up has a warning instead of the mascot", async ({ page }) => {
  await page.goto("/strategies");
  await expect(mark(page)).toHaveAttribute("data-mascot", "login");
  await expect(page.getByRole("link", { name: t("shell.homeLabel") })).toHaveAttribute("title", t("live.moveNeedsYou"));
  const move = await page.evaluate(async () =>
    ((await (await fetch("/api/crosschain/bridges")).json()) as { id: string }[]).find((op) => op.id === "br_stuck"),
  );
  await emit(page, { type: "move", move: { ...move, id: "br_other" } });
  await expect(popUp(page, t("live.moveNeedsYou"))).toBeVisible();
  await expect(popUp(page, t("live.moveNeedsYou")).locator("[data-mascot]")).toHaveCount(0);
});

test("mascot: a transfer whose fate is not known is not mourned", async ({ page }) => {
  await page.goto("/strategies");
  await expect(mark(page)).toBeVisible();
  const sent = await page.evaluate(async () => {
    const { items } = (await (await fetch("/api/executions?limit=500")).json()) as { items: { kind: string }[] };
    return items.find((e) => e.kind === "withdraw");
  });
  await emit(page, { type: "execution", execution: { ...sent, id: "x_unknown", status: "failed", fundsStatus: "UNVERIFIED" } });
  const said = popUp(page, t("wallets.transfer.outcome.unknownTitle"));
  await expect(said).toContainText(t("wallets.transfer.outcome.unknownBody"));
  await expect(said.locator("[data-mascot]")).toHaveAttribute("data-mascot", "check");
  await expect(mark(page)).not.toHaveAttribute("data-mascot", "sad");

  // One the network refused has failed: nothing about it is being checked.
  const error = "On-chain failure (transfer): execution reverted";
  await emit(page, { type: "execution", execution: { ...sent, id: "x_refused", status: "failed", fundsStatus: "UNVERIFIED", error, dvfCode: "DVF-TX-006" } });
  await expect(popUp(page, "Failed on chain").locator("[data-mascot]")).toHaveAttribute("data-mascot", "sad");
  await expect(mark(page)).toHaveAttribute("data-mascot", "sad");
});

test("mascot: a stop made here is told by the banner and the mark, one made elsewhere also by a pop-up", async ({ page }) => {
  const pressStop = async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("killSwitch.stopTitle") });
    await dialog.getByRole("button", { name: t("killSwitch.stopConfirm") }).click();
    await expect(dialog).toBeHidden();
  };
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await pressStop();
  await expect(mark(page)).toHaveAttribute("data-mascot", "alarm");
  await expect(page.getByRole("alert").filter({ hasText: t("killSwitch.bannerTitle") })).toBeVisible();
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);

  // The mock forgets the stop with the page.
  await page.reload();
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  // It is news only against the settings the page has read: until then it is said again.
  await expect(async () => {
    await emit(page, { type: "state", tradingMode: "paper", killSwitch: true });
    await expect(popUp(page, t("killSwitch.bannerTitle")).locator("[data-mascot]")).toHaveAttribute("data-mascot", "alarm", { timeout: 1_000 });
  }).toPass();
});

test("mascot: an open batch acts what its line says, beside its first buy", async ({ page }) => {
  await page.goto("/activity?open=batch_act_running");
  const row = page.locator('[data-feed-row="batch-batch_act_running"]');
  const mascot = row.locator("[data-mascot]");
  await expect(row.getByTestId("batch-progress")).toContainText(t("activity.progress.wait.confirming", { symbol: "WIF" }));
  await expect(mascot).toHaveAttribute("data-mascot", "confirm");
  // It takes no room of its own: it stands left of the panel, level with the first line in it.
  const figure = (await mascot.boundingBox())!;
  const list = (await row.getByRole("list", { name: t("activity.row.assets") }).boundingBox())!;
  expect(figure.x + figure.width).toBeLessThan(list.x);
  expect(Math.abs(figure.y - list.y)).toBeLessThan(12);

  // A batch that was over before it was opened has none.
  await page.goto("/activity?open=batch_act_delivered");
  await expect(page.locator('[data-feed-row="batch-batch_act_delivered"]').getByRole("list", { name: t("activity.row.assets") })).toBeVisible();
  await expect(page.locator('[data-feed-row="batch-batch_act_delivered"] [data-mascot]')).toHaveCount(0);
});

test("mascot: a server that never answers the stream is said too", async ({ page }) => {
  await page.addInitScript(() => {
    class Silent {
      static readonly CLOSED = 2;
      readyState = 0;
      close() {}
    }
    Object.defineProperty(window, "EventSource", { configurable: true, get: () => Silent, set() {} });
  });
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await expect(popUp(page, t("live.lost")).locator("[data-mascot]")).toHaveAttribute("data-mascot", "away", { timeout: 15_000 });
  await expect(mark(page)).toHaveAttribute("data-mascot", "away");
});

test("mascot: how things stand can't be read, so the mark is not calm", async ({ page }) => {
  await page.goto("/strategies?mock=error");
  await expect(mark(page)).toHaveAttribute("data-mascot", "away", { timeout: 15_000 });
  await expect(page.getByRole("link", { name: t("shell.homeLabel") })).toHaveAttribute("title", t("app.cannotReach"));
});

test("mascot: a server that stops answering is said once, and taken back when it answers", async ({ page }) => {
  await page.addInitScript(() => {
    const streams: EventSource[] = [];
    let source = window.EventSource;
    Object.defineProperty(window, "EventSource", {
      configurable: true,
      get: () => source,
      set(Next: typeof EventSource) {
        source = class extends Next {
          constructor(url: string | URL) {
            super(url);
            streams.push(this);
          }
        };
      },
    });
    Object.assign(window, { __streams: streams });
  });
  const connection = (up: boolean) =>
    page.evaluate((open) => {
      const stream = (
        window as unknown as { __streams: { readyState: number; onopen: ((e: Event) => void) | null; onerror: ((e: Event) => void) | null }[] }
      ).__streams.at(-1)!;
      stream.readyState = open ? 1 : 0;
      if (open) stream.onopen?.(new Event("open"));
      else stream.onerror?.(new Event("error"));
    }, up);
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);

  await page.waitForFunction(() => (window as unknown as { __streams: EventSource[] }).__streams.at(-1)?.readyState === 1);

  // A blink of the connection is not worth a word.
  await connection(false);
  await connection(true);
  await connection(false);
  await expect(popUp(page, t("live.lost")).locator("[data-mascot]")).toHaveAttribute("data-mascot", "away", { timeout: 15_000 });
  await expect(mark(page)).toHaveAttribute("data-mascot", "away");
  await connection(true);
  await expect(popUp(page, t("live.back")).locator("[data-mascot]")).toHaveAttribute("data-mascot", "resume");
  await expect(popUp(page, t("live.lost"))).toHaveCount(0);
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM, { timeout: 10_000 });
});

test("mascot: it covers its eyes while a password is typed", async ({ page }) => {
  await page.goto("/wallets/security");
  await page.getByRole("button", { name: t("wallets.security.download") }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.security.backup.downloadTitle") });
  await expect(dialog.locator("[data-mascot]")).toHaveAttribute("data-mascot", "rest");
  await dialog.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill("wrong");
  await expect(dialog.locator("[data-mascot]")).toHaveAttribute("data-mascot", "shy");
  await expect(dialog.locator("[data-mascot]")).not.toHaveClass(/animate-code-shake/);
  await page.keyboard.press("Enter");
  await expect(dialog.locator("[data-mascot]")).toHaveClass(/animate-code-shake/);
});

test("mascot: over the vault's password it sleeps until somebody is there, never looks, and peeks at a shown one", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  await page.goto("/?mock=vault-locked");
  const mascot = page.getByRole("main").locator("[data-mascot]");
  const password = page.getByLabel(t("auth.vault.masterPassword"), { exact: true });
  await expect(password).toBeFocused();
  await expect(mascot).toHaveAttribute("data-mascot", "asleep");
  await password.click();
  await expect(mascot).toHaveAttribute("data-mascot", "awake");
  await password.fill("wrong");
  await expect(mascot).toHaveAttribute("data-mascot", "covered");
  await page.getByRole("button", { name: t("auth.vault.showPassword") }).click();
  await expect(mascot).toHaveAttribute("data-mascot", "peek");
  await password.press("Enter");
  await expect(page.getByText(t("auth.vault.wrongPassword"))).toBeVisible();
  await expect(mascot).toHaveAttribute("data-mascot", "kind");
  await password.fill("Correct-Horse-Battery-9");
  await password.press("Enter");
  await expect(mascot).toHaveAttribute("data-mascot", "opened");
});

test("mascot: a new password can be set on a low window without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto("/?mock=vault-new,noseed");
  const mascot = page.getByRole("main").locator("[data-mascot]");
  await expect(mascot).toHaveAttribute("data-mascot", "awake");
  await page.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill("Correct-Horse-Battery-9");
  await expect(mascot).toHaveAttribute("data-mascot", "covered");
  await expect(page.getByRole("button", { name: t("common.continue") })).toBeInViewport({ ratio: 1 });
});

test("mascot: on an empty page it is at rest until a strategy is on; a page that could not load has it puzzled", async ({ page }) => {
  await page.goto("/portfolio?mock=empty");
  const mascot = page.getByRole("main").locator("[data-mascot]");
  await expect(page.getByRole("heading", { level: 2, name: t("portfolio.emptyTitle") })).toBeVisible();
  await expect(mascot).toHaveAttribute("data-mascot", "rest");
  await page.goto("/portfolio?mock=error");
  await expect(mascot).toHaveAttribute("data-mascot", "away", { timeout: 15_000 });
});

test("mascot: it notices the pointer, is tickled by a press and dizzy after many", async ({ page }) => {
  await page.goto("/settings/trading?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await mark(page).hover();
  await expect(mark(page)).toHaveAttribute("data-mascot", "perk");
  await mark(page).click();
  await expect(mark(page)).toHaveAttribute("data-mascot", "giggle");
  await page.mouse.move(700, 500);
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await mark(page).click({ clickCount: 4 });
  await expect(mark(page)).toHaveAttribute("data-mascot", "dizzy");
});

/** What it thinks right now, in very small text beside it. */
const thought = (page: Page) => page.locator("header [data-thought]");

test("mascot: a press has a thought at once, which moves nothing, takes no click and goes by itself", async ({ page }) => {
  await page.goto("/settings/trading?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await expect(thought(page)).toHaveCount(0);
  const home = page.getByRole("link", { name: t("shell.homeLabel") });
  const tabs = page.getByRole("banner").getByRole("navigation");
  // The press opens Home, whose height is its own: where the page begins must stay.
  const top = async () => (await page.getByRole("main").boundingBox())!.y;
  const places = async () => [await home.boundingBox(), await tabs.boundingBox(), await top()] as const;
  const before = await places();

  await home.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/(\?.*)?$/);
  await expect(thought(page)).toHaveText(/.{10,}/);
  await expect(mark(page)).toHaveAttribute("data-mascot", "think");
  await expect(thought(page)).toHaveAttribute("aria-hidden", "true");
  await expect(thought(page)).toHaveCSS("pointer-events", "none");
  expect(await places()).toEqual(before);
  // It ends before the tabs.
  const line = (await thought(page).boundingBox())!;
  expect(line.x + line.width).toBeLessThan(before[1]!.x);

  await expect(thought(page)).toHaveCount(0);
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
});

test("mascot: thoughts come by themselves, none right after arrival", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-17T12:00:00Z") });
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await page.clock.runFor(50_000);
  await expect(thought(page)).toHaveCount(0);
  await expect(async () => {
    await page.clock.runFor(2_000);
    expect(await thought(page).count()).toBe(1);
  }).toPass({ intervals: [50], timeout: 25_000 });
});

test("mascot: no thoughts while buying is stopped, nor where the bar has no room", async ({ page }) => {
  const home = page.getByRole("link", { name: t("shell.homeLabel") });
  await page.goto("/strategies?mock=kill");
  await expect(mark(page)).toHaveAttribute("data-mascot", "alarm");
  await home.click();
  await expect(thought(page)).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/strategies?mock=empty");
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
  await home.click();
  await expect(mark(page)).toHaveAttribute("data-mascot", "giggle");
  await expect(thought(page)).toHaveCount(0);
  await expect(mark(page)).toHaveAttribute("data-mascot", CALM);
});

test("mascot: wanted calm, it stands still without a thought, and still reacts", async ({ page }) => {
  await page.goto("/settings/account?mock=empty");
  const choice = page.getByRole("radiogroup", { name: t("mascot.title") });
  await expect(choice.getByRole("radio", { name: t("mascot.lively") })).toHaveAttribute("aria-checked", "true");
  await choice.getByRole("radio", { name: t("mascot.calm") }).click();
  await expect(mark(page)).toHaveAttribute("data-mascot", "rest");
  await page.reload();
  await expect(choice.getByRole("radio", { name: t("mascot.calm") })).toHaveAttribute("aria-checked", "true");
  await expect(mark(page)).toHaveAttribute("data-mascot", "rest");
  await mark(page).click();
  await expect(mark(page)).toHaveAttribute("data-mascot", "giggle");
  await expect(thought(page)).toHaveCount(0);
  await page.mouse.move(700, 500);
  await expect(mark(page)).toHaveAttribute("data-mascot", "rest");
});

test("mascot: it writes a new API key, is glad of it, then covers its eyes over the secret", async ({ page }) => {
  await page.goto("/settings/integrations");
  await page.getByRole("button", { name: t("settings.shell.newKey.button"), exact: true }).click();
  const form = page.getByRole("dialog", { name: t("settings.shell.newKey.title") });
  await expect(form.locator("[data-mascot]")).toHaveAttribute("data-mascot", "login");
  await form.locator("#key-name").fill("laptop");
  await expect(form.locator("[data-mascot]")).toHaveAttribute("data-mascot", "sign");
  await form.getByRole("radio", { name: t("settings.keys.scopeRead"), exact: true }).click();
  await form.getByRole("button", { name: t("settings.keys.create") }).click();
  const secret = page.getByRole("dialog", { name: t("settings.keys.copyTitle") });
  await expect(secret.locator("[data-mascot]")).toHaveAttribute("data-mascot", "glad");
  await expect(secret.locator("[data-mascot]")).toHaveAttribute("data-mascot", "shy");
});
