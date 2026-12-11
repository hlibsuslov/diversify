import { test as base, expect } from "@playwright/test";

export interface ConsoleOptions {
  /** Console errors this test expects (a refused request it provokes on purpose, for example). */
  allowedConsoleErrors: RegExp[];
}

/**
 * The base test for every scenario: an error in the browser console or an uncaught exception in the page fails the
 * test, unless the test lists it in `allowedConsoleErrors`.
 */
export const test = base.extend<ConsoleOptions>({
  allowedConsoleErrors: [[], { option: true }],
  page: async ({ page, allowedConsoleErrors }, use) => {
    const problems: string[] = [];
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const text = message.text();
      if (!allowedConsoleErrors.some((pattern) => pattern.test(text))) problems.push(`console.error: ${text}`);
    });
    page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
    await use(page);
    expect(problems, "errors in the browser console").toEqual([]);
  },
});

export { expect };
