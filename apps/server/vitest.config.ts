import { defineConfig } from "vitest/config";

// CI runs the tests in shards (one part each, `--shard`) and checks the thresholds once on the merged report (`--merge-reports`):
// a part alone covers only what its own tests reach, so a shard run skips them.
const SHARD = process.argv.some((a) => a.startsWith("--shard"));

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: "forks",
    setupFiles: ["./test/no-network.setup.ts"],
    // Used by `pnpm test:coverage` (CI); `pnpm test` runs without coverage.
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary", "json-summary"],
      // A ratchet: each value is the measured coverage rounded down, minus 0.5. Raise them when coverage grows; never
      // lower them to make a change pass.
      thresholds: SHARD
        ? {}
        : {
            lines: 93.5,
            statements: 89.5,
            functions: 89.5,
            branches: 83.5,
            "src/engine/**": { lines: 95.5, statements: 91.5, functions: 87.5, branches: 86.5 },
            "src/chains/**": { lines: 96.5, statements: 94.5, functions: 96.5, branches: 88.5 },
            "src/vault/**": { lines: 98.5, statements: 94.5, functions: 99.5, branches: 91.5 },
            "src/api/**": { lines: 87.5, statements: 82.5, functions: 80.5, branches: 70.5 },
          },
    },
  },
});
