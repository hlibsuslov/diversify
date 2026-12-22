import { afterEach, expect, it, vi } from "vitest";
import { NATIVE } from "@diversify/shared";
import { runBatch } from "./speed-world.ts";
import { WSOL } from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// Production, 2026-12-22: "Simulation returned 0 below the minimum 8181763; not signing", on every try.
it("buys the SOL of a basket and sends the owner exactly what it paid, as SOL", async () => {
  const inserted = vi.spyOn((await import("../../src/db/store.ts")).Store.prototype, "insertExecution");
  const r = await runBatch({ keyed: false, buys: 2, sol: true, landsAfterMs: () => 1_000 });
  expect(r.confirmed).toBe(4);
  const forwards = inserted.mock.calls.map(([e]) => e).filter((e) => e.kind === "forward");
  const buys = inserted.mock.results.map((x) => x.value as { id: string; kind: string; assetOut: string | null } | null).filter((e) => e?.kind === "auto_buy");
  const sol = buys.find((e) => e?.assetOut === WSOL);
  // $1 at $150 a SOL.
  expect(forwards.find((e) => e.parentId === sol?.id)).toMatchObject({ assetIn: NATIVE, amountIn: "6666666" });
}, 60_000);
