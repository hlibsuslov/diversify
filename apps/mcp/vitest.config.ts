import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Used by `pnpm test:coverage` (CI); `pnpm test` runs without coverage.
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary", "json-summary"],
      // A ratchet: each value is the measured coverage rounded down, minus 0.5. Raise them when coverage grows; never
      // lower them to make a change pass.
      thresholds: { lines: 89.5, statements: 87.5, functions: 88.5, branches: 77.5 },
    },
  },
});
