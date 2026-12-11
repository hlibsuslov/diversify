import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Used by `pnpm test:coverage` (CI); `pnpm test` runs without coverage.
    coverage: { provider: "v8", include: ["src/**"], reporter: ["text-summary", "json-summary"] },
  },
});
