import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { createApp, type App } from "../src/app.ts";
import { buildServer } from "../src/api/http.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

/** What the engine makes of a schedule (ADR 0021): a missed run, a restart and an edit, for the first form and for a calendar alike. */

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const usd = (n: number) => BigInt(n) * 10n ** 6n;
const PASSWORD = "correct horse battery staple";
/** A Wednesday, 08:00 in Kyiv and 06:00 UTC. */
const START = new Date("2027-01-06T06:00:00Z");

let dir: string;
let app: App;
let server: FastifyInstance;
let wallet: Wallet;

async function boot() {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
}
async function restart() {
  await server.close();
  app.stop();
  await boot();
  // The simulated chain starts anew too: without its coin for fees the wallet would turn part of the pot into gas.
  app.chains.mock.injectDeposit(wallet.address, NATIVE, 10n ** 18n);
  // Until the owner unlocks the vault nothing is planned, due or not.
  expect((await call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(200);
}
async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}
const time = (iso: string) => vi.setSystemTime(new Date(iso));

async function strategy(schedule: object): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "One", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Timed",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const read = async (id: string) => (await call<Strategy>("GET", `/api/strategies/${id}`)).body;
async function reschedule(id: string, schedule: object) {
  const { state: _, ...input } = await read(id);
  const res = await call<Strategy>("PUT", `/api/strategies/${id}`, { ...input, schedule });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
async function deposit(amount: bigint) {
  const res = await call("POST", "/api/deposits/simulate", { walletId: wallet.id, asset: mUSD, amount: amount.toString() });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
/** What the scheduler has made so far: the dollars of each buy, oldest first. Ticks twice: a second look must change nothing. */
async function bought(): Promise<number[]> {
  await app.scheduler.tick();
  await app.scheduler.tick();
  const { items } = app.store.listExecutions({ limit: 100, offset: 0 });
  return items
    .filter((e) => e.kind === "auto_buy")
    .reverse()
    .map((e) => Number(e.amountIn) / 1e6);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-schedule-"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  await boot();
  await call("POST", "/api/vault/init", { password: PASSWORD });
  wallet = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(wallet.address, NATIVE, 10n ** 18n);
  await app.monitor.tick("mock");
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const DAILY = {
  "interval, the first form": { mode: "interval", every: "day", atUtc: "12:00", weekday: 1 },
  "calendar in UTC": { mode: "calendar", every: "day", times: ["12:00"], timeZone: "UTC" },
  "calendar in Kyiv": { mode: "calendar", every: "day", times: ["14:00"], timeZone: "Europe/Kyiv" },
};

describe.each(Object.entries(DAILY))("every day at 12:00 UTC: %s", (_, schedule) => {
  it("waits for its time, spends the pot once, and waits for the next", async () => {
    const s = await strategy(schedule);
    expect(s.schedule).toEqual(schedule);
    expect(s.state.nextRunAt).toBe("2027-01-06T12:00:00.000Z");
    expect(s.state.nextRuns).toEqual([6, 7, 8, 9, 10].map((d) => `2027-01-${String(d).padStart(2, "0")}T12:00:00.000Z`));
    await deposit(usd(100));
    expect(await bought()).toEqual([]);
    expect((await read(s.id)).state.waitingReason).toBe("Next run 2027-01-06 12:00 UTC");
    time("2027-01-06T12:00:00Z");
    expect(await bought()).toEqual([100]);
    await deposit(usd(50));
    expect(await bought()).toEqual([100]);
    time("2027-01-07T12:00:00Z");
    expect(await bought()).toEqual([100, 50]);
  });

  it("makes one buy of the runs missed while the engine was off, at once, and none more after another restart", async () => {
    const s = await strategy(schedule);
    await deposit(usd(100));
    expect(await bought()).toEqual([]);
    time("2027-01-09T15:30:00Z"); // four runs later
    await restart();
    const state = (await read(s.id)).state;
    expect([state.nextRunAt, state.nextRuns[0]]).toEqual(["2027-01-06T12:00:00.000Z", "2027-01-10T12:00:00.000Z"]);
    expect(await bought()).toEqual([100]);
    await restart();
    await deposit(usd(50));
    expect(await bought()).toEqual([100]);
    expect((await read(s.id)).state.nextRunAt).toBe("2027-01-10T12:00:00.000Z");
  });

  it("a run with nothing in the pot stays due: the next money is spent as it comes", async () => {
    await strategy(schedule);
    time("2027-01-06T18:00:00Z");
    expect(await bought()).toEqual([]);
    await deposit(usd(100));
    expect(await bought()).toEqual([100]);
    await deposit(usd(50));
    expect(await bought()).toEqual([100]);
  });
});

describe("an edit of the schedule", () => {
  const daily = DAILY["calendar in Kyiv"];

  it("never spends again what a run spent: a time already used up is not run a second time", async () => {
    const s = await strategy(daily);
    await deposit(usd(100));
    time("2027-01-06T12:00:30Z");
    expect(await bought()).toEqual([100]);
    await deposit(usd(50));
    // The same instant in every form, and a restart between.
    for (const schedule of [...Object.values(DAILY), daily]) {
      const edited = await reschedule(s.id, schedule);
      expect(edited.schedule).toEqual(schedule);
      expect(edited.state.nextRunAt).toBe("2027-01-07T12:00:00.000Z");
      await restart();
      expect(await bought()).toEqual([100]);
    }
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([usd(50).toString()]);
    time("2027-01-07T12:00:00Z");
    expect(await bought()).toEqual([100, 50]);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("counts from the last buy, as it always did: a new time that passed since then is due at once, for the money of the pot only", async () => {
    const s = await strategy(daily);
    await deposit(usd(100));
    time("2027-01-06T12:00:30Z");
    expect(await bought()).toEqual([100]);
    await deposit(usd(50));
    time("2027-01-06T15:00:00Z");
    // 16:00 in Kyiv was an hour ago, after the last buy.
    expect((await reschedule(s.id, { ...daily, times: ["14:00", "16:00", "20:00"] })).state.nextRunAt).toBe("2027-01-06T14:00:00.000Z");
    expect(await bought()).toEqual([100, 50]);
    await deposit(usd(25));
    expect(await bought()).toEqual([100, 50]);
    time("2027-01-06T18:00:00Z");
    expect(await bought()).toEqual([100, 50, 25]);
  });
});

describe("the change of the clock", () => {
  it("in autumn a time that happens twice is one buy", async () => {
    time("2027-10-30T12:00:00Z");
    await strategy({ mode: "calendar", every: "day", times: ["03:30"], timeZone: "Europe/Kyiv" });
    await deposit(usd(100));
    time("2027-10-31T00:30:00Z");
    expect(await bought()).toEqual([100]);
    await deposit(usd(50));
    time("2027-10-31T01:30:00Z"); // 03:30 on the wall again
    expect(await bought()).toEqual([100]);
    time("2027-11-01T01:30:00Z");
    expect(await bought()).toEqual([100, 50]);
  });

  it("in spring a time that doesn't exist is bought at the jump", async () => {
    time("2027-03-27T12:00:00Z");
    await strategy({ mode: "calendar", every: "day", times: ["03:30"], timeZone: "Europe/Kyiv" });
    await deposit(usd(100));
    time("2027-03-28T00:59:59Z");
    expect(await bought()).toEqual([]);
    time("2027-03-28T01:00:00Z");
    expect(await bought()).toEqual([100]);
  });
});

it("the API refuses a schedule that would never run, and an interval with a calendar's fields", async () => {
  const s = await strategy({ mode: "per_deposit" });
  expect(s.state).toMatchObject({ nextRunAt: null, nextRuns: [] });
  const { state: _, ...input } = await read(s.id);
  for (const schedule of [
    { mode: "calendar", every: "week", times: ["09:00"], timeZone: "UTC" },
    { mode: "calendar", every: "day", times: ["09:00"], timeZone: "Europe/Atlantis" },
    { mode: "interval", every: "week", weekdays: [1, 4] },
  ])
    expect((await call("PUT", `/api/strategies/${s.id}`, { ...input, schedule })).status, JSON.stringify(schedule)).toBe(400);
  expect((await read(s.id)).schedule).toEqual({ mode: "per_deposit" });
});
