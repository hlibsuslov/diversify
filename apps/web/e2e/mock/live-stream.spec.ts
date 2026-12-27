import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("live stream: one stream serves every page, and what ended while the owner changed the page is still told", async ({ page }) => {
  await page.addInitScript(() => {
    const opened: string[] = [];
    let source = window.EventSource;
    // The dev mock puts its own in place when it starts.
    Object.defineProperty(window, "EventSource", {
      configurable: true,
      get: () => source,
      set(Next: typeof EventSource) {
        source = class extends Next {
          constructor(url: string | URL) {
            super(url);
            opened.push(String(url));
          }
        };
      },
    });
    Object.assign(window, { __opened: opened });
  });
  const opened = () => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened.length);
  await page.goto("/strategies");
  // React's strict mode mounts twice in development.
  await expect.poll(opened).toBeGreaterThan(0);
  const before = await opened();

  // The last buy of a batch is over; the notifier waits a moment for the others before it says so.
  await page.evaluate(async () => {
    const { items } = (await (await fetch("/api/executions?limit=500")).json()) as { items: { batchId: string | null; status: string }[] };
    const last = items.find((e) => e.batchId === "batch_act_delivered" && e.status === "confirmed");
    (window as unknown as { __mockEmit: (event: unknown) => void }).__mockEmit({ type: "execution", execution: last });
  });
  await goTo(page, "wallets");
  await goTo(page, "portfolio");

  const popUp = page.locator("[data-sonner-toast]").filter({ hasText: t("live.boughtAssets", { count: 3 }) });
  await expect(popUp).toBeVisible();
  expect(await opened()).toBe(before);
  // Its button leads on from the page the owner is on now.
  await popUp.getByRole("button", { name: t("live.view") }).click();
  await expect(page).toHaveURL(/\/activity\?open=batch_act_delivered/);
});
