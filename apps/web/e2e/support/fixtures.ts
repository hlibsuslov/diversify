import { test as base, expect } from "@playwright/test";

export interface ConsoleGuard {
  /**
   * Forgives browser console errors whose text or source URL matches `pattern` from now on, for a step that provokes
   * one on purpose (a refused sign-in makes Chromium log the 401 response, for example). Uncaught exceptions are never
   * forgiven.
   */
  allow(pattern: RegExp): void;
}

/**
 * The base test for every scenario: an error in the browser console or an uncaught exception in the page fails the
 * test, unless the test allowed it with `consoleGuard.allow` before it happened.
 */
export const test = base.extend<{ consoleGuard: ConsoleGuard }>({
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
