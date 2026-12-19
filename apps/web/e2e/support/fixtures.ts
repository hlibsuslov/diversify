import { test as base, expect } from "@playwright/test";

export interface ConsoleGuard {
  /**
   * Forgives browser console errors whose text or source URL matches `pattern` from now on, for a step that provokes
   * one on purpose (a refused sign-in makes Chromium log the 401 response, for example). Uncaught exceptions are never
   * forgiven.
   */
  allow(pattern: RegExp): void;
}

export interface ClockOptions {
  /**
   * Where the page's clock starts (it runs on from there), set in playwright.config.ts for the dev mock's projects: the
   * mock dates its data from the page's clock, so "Today", "Yesterday" and the market's hours read the same whenever the
   * suite runs, also just after midnight UTC. A test may still fix a time of its own with `page.clock`.
   */
  pageTime: string | undefined;
}

/**
 * The base test for every scenario: an error in the browser console or an uncaught exception in the page fails the
 * test, unless the test allowed it with `consoleGuard.allow` before it happened.
 */
export const test = base.extend<ClockOptions & { consoleGuard: ConsoleGuard; pageClock: undefined }>({
  pageTime: [undefined, { option: true }],
  pageClock: [
    async ({ page, pageTime }, use) => {
      if (pageTime) await page.clock.setSystemTime(new Date(pageTime));
      await use(undefined);
    },
    { auto: true },
  ],
  consoleGuard: [
    async ({ page }, use) => {
      const allowed: RegExp[] = [];
      const problems: string[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = message.text();
        const { url } = message.location();
        if (!allowed.some((pattern) => pattern.test(text) || pattern.test(url))) problems.push(`console.error: ${text} (${url})`);
      });
      page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
      await use({ allow: (pattern) => void allowed.push(pattern) });
      expect(problems, "errors in the browser console").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
