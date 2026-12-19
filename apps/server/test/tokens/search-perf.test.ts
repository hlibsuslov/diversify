import { describe, expect, it } from "vitest";
import { TokenQuery } from "@diversify/shared";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";

/** A catalog the size of a real one (lists plus CoinGecko's top 1000 on three chains): 50,000 tokens. */
function catalog(): Store {
  const store = new Store(openDb(":memory:"));
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const word = (n: number, len: number) => Array.from({ length: len }, (_, i) => letters[((n * (i + 7) * 2654435761) % 26) >>> 0]).join("");
  const insert = store.db.prepare(
    `INSERT INTO tokens (chain, address, symbol, name, decimals, sources, verified, favorite, tags, liquidity_usd, mcap_rank, coingecko_id, asset_class, stock, updated_at)
     VALUES (?, ?, ?, ?, 18, '["test"]', ?, 0, '[]', ?, ?, ?, ?, ?, '2026-12-19T00:00:00.000Z')`,
  );
  store.db.exec("BEGIN");
  for (let i = 0; i < 50_000; i++) {
    const chain = ["ethereum", "bsc", "solana"][i % 3]!;
    const symbol = word(i, 3 + (i % 3)).toUpperCase();
    const stock =
      i % 97 === 0
        ? JSON.stringify({
            provider: "xstocks",
            ticker: symbol.slice(0, 4),
            isin: null,
            halted: false,
            multiplier: null,
            referencePriceUsd: null,
            referenceAt: null,
          })
        : null;
    insert.run(
      chain,
      `0x${i.toString(16).padStart(40, "0")}`,
      symbol,
      `${word(i + 1, 6)} ${word(i + 2, 5)} Token`,
      i % 3 === 0 ? 1 : 0,
      i % 5 === 0 ? i * 13 : null,
      i % 50 === 0 ? (i / 50) % 1000 || 1 : null,
      i % 50 === 0 ? `cg-${i % 3000}` : null,
      stock ? "stock" : "crypto",
      stock,
    );
  }
  store.db.exec("COMMIT");
  return store;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
function time(run: () => unknown): number {
  run(); // warm the statement cache
  return median(
    Array.from({ length: 5 }, () => {
      const started = performance.now();
      run();
      return performance.now() - started;
    }),
  );
}

describe("search speed on a 50,000-token catalog", () => {
  const store = catalog();
  // What the search did before it ranked (substring match, liquidity order, one page and its count): the yardstick.
  const plain = (q: string) => () => {
    const args = [`%${q}%`, `%${q}%`];
    store.db.prepare("SELECT COUNT(*) c FROM tokens WHERE symbol LIKE ? OR name LIKE ?").get(...args);
    store.db.prepare("SELECT * FROM tokens WHERE symbol LIKE ? OR name LIKE ? ORDER BY liquidity_usd DESC NULLS LAST LIMIT 50").all(...args);
  };

  // 8x and a 60 ms floor: CI runs under coverage on shared runners (41 vs 8.5 ms seen there); the regression this guards
  // against scored every row first and was ~50x (263 vs 5 ms).
  for (const q of ["a", "eth", "usdc", "nvidia", "link", "0x0000000000000000000000000000000000000abc"]) {
    it(`ranks "${q}" within a few times the plain substring search`, () => {
      const ranked = time(() => store.queryTokens(TokenQuery.parse({ q, limit: 50 })));
      const baseline = time(plain(q));
      expect(ranked, `ranked ${ranked.toFixed(1)} ms, plain ${baseline.toFixed(1)} ms`).toBeLessThan(Math.max(60, baseline * 8));
    });
  }
});
