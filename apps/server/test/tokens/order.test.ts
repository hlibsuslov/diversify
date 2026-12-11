import { beforeEach, describe, expect, it } from "vitest";
import type { TokenQuery } from "@diversify/shared";
import { openDb, type Db } from "../../src/db/db.ts";
import { tokenOrderBy } from "../../src/tokens/order.ts";

let db: Db;

interface Row {
  symbol: string;
  chain?: string;
  address?: string;
  liq?: number | null;
  rank?: number | null;
  favorite?: number;
  verified?: number;
}

let seq = 0;
function add(r: Row): void {
  db.prepare(
    "INSERT INTO tokens (chain, address, symbol, name, decimals, verified, favorite, liquidity_usd, mcap_rank, updated_at) VALUES (?, ?, ?, ?, 18, ?, ?, ?, ?, ?)",
  ).run(
    r.chain ?? "ethereum",
    r.address ?? `0x${String(++seq).padStart(40, "0")}`,
    r.symbol,
    r.symbol,
    r.verified ?? 0,
    r.favorite ?? 0,
    r.liq ?? null,
    r.rank ?? null,
    "2026-01-01T00:00:00.000Z",
  );
}

const order = (sort: TokenQuery["sort"], dir?: TokenQuery["dir"], limit = 100) =>
  (db.prepare(`SELECT symbol FROM tokens ORDER BY ${tokenOrderBy(sort, dir)} LIMIT ${limit}`).all() as { symbol: string }[]).map((r) => r.symbol);

beforeEach(() => {
  db = openDb(":memory:");
  seq = 0;
});

describe("tokenOrderBy", () => {
  it("runs each sort its natural way when no direction is given, and flips on request", () => {
    add({ symbol: "B", liq: 20 });
    add({ symbol: "A", liq: 10 });
    add({ symbol: "C", liq: 30 });
    expect(order("liquidity")).toEqual(["C", "B", "A"]);
    expect(order("liquidity", "desc")).toEqual(["C", "B", "A"]);
    expect(order("liquidity", "asc")).toEqual(["A", "B", "C"]);
    expect(order("symbol")).toEqual(["A", "B", "C"]);
    expect(order("symbol", "desc")).toEqual(["C", "B", "A"]);
  });

  it("puts tokens without a value last in both directions", () => {
    add({ symbol: "NONE1" });
    add({ symbol: "LOW", liq: 1 });
    add({ symbol: "NONE0" });
    add({ symbol: "HIGH", liq: 9 });
    expect(order("liquidity", "desc")).toEqual(["HIGH", "LOW", "NONE0", "NONE1"]);
    expect(order("liquidity", "asc")).toEqual(["LOW", "HIGH", "NONE0", "NONE1"]);
    add({ symbol: "R2", rank: 2 });
    add({ symbol: "R1", rank: 1 });
    expect(order("rank").slice(0, 2)).toEqual(["R1", "R2"]);
    expect(order("rank", "desc").slice(0, 2)).toEqual(["R2", "R1"]);
  });

  it("is not overridden by favorites or verified rows", () => {
    add({ symbol: "SMALL", liq: 1, favorite: 1, verified: 1 });
    add({ symbol: "BIG", liq: 100, favorite: 0, verified: 0 });
    expect(order("liquidity")).toEqual(["BIG", "SMALL"]);
  });

  it("breaks ties by symbol, then chain and address, so pages never reshuffle", () => {
    add({ symbol: "same", chain: "solana", address: "b", liq: 5 });
    add({ symbol: "SAME", chain: "ethereum", address: "z", liq: 5 });
    add({ symbol: "same", chain: "solana", address: "a", liq: 5 });
    add({ symbol: "alpha", liq: 5 });
    const rows = (dir: "asc" | "desc") =>
      db
        .prepare(`SELECT chain, address FROM tokens ORDER BY ${tokenOrderBy("liquidity", dir)}`)
        .all()
        .map((r) => `${(r as { chain: string }).chain}:${(r as { address: string }).address.slice(-1)}`);
    expect(rows("desc")).toEqual(rows("asc"));
    expect(rows("desc")).toEqual(["ethereum:1", "ethereum:z", "solana:a", "solana:b"]);
  });

  it("sorts symbols without regard to case, and a blank symbol goes last either way", () => {
    for (const s of ["beta", "Alpha", "", "gamma", "Delta"]) add({ symbol: s });
    expect(order("symbol")).toEqual(["Alpha", "beta", "Delta", "gamma", ""]);
    expect(order("symbol", "desc")).toEqual(["gamma", "Delta", "beta", "Alpha", ""]);
  });

  it("orders 10,000 tokens by every sort in well under 100 ms", () => {
    db.exec("BEGIN");
    for (let i = 0; i < 10_000; i++) {
      add({
        symbol: `T${(i * 7919) % 10_000}`,
        chain: ["ethereum", "bsc", "solana"][i % 3] as string,
        liq: i % 900 === 0 ? i : null,
        rank: i % 9 === 0 ? i : null,
      });
    }
    db.exec("COMMIT");
    const sorts: TokenQuery["sort"][] = ["liquidity", "volume", "marketCap", "change24h", "rank", "symbol", "updated"];
    for (const sort of sorts) {
      for (const dir of ["asc", "desc"] as const) {
        const sql = `SELECT * FROM tokens ORDER BY ${tokenOrderBy(sort, dir)} LIMIT 50 OFFSET 0`;
        const started = performance.now();
        const rows = db.prepare(sql).all();
        expect(performance.now() - started).toBeLessThan(100);
        expect(rows).toHaveLength(50);
      }
    }
  });
});
