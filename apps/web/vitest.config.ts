import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests only (test/**). The Playwright specs in e2e/ run with `pnpm test:e2e`.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    setupFiles: ["test/support/server-texts.ts"],
  },
});
