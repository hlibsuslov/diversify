/**
 * A world in which two runs of the same code are the same run: a clock that only moves when a scenario moves it, random numbers from a
 * seed, no network, and a record of everything that leaves the program (database writes, chain calls, requests). `install` must run before
 * the server is imported: the server takes `scrypt`, `randomUUID` and the timers when it loads.
 */
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync, StatementSync } from "node:sqlite";

const START = Date.parse("2026-12-22T10:00:00.000Z"); // a Tuesday; the US market opens at 14:30 UTC
const real = { setImmediate: globalThis.setImmediate, Date: globalThis.Date, scryptSync: crypto.scryptSync };

/** mulberry32: small, fast and the same everywhere. */
export function randomFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// ---------------- the clock ----------------

const clock = { now: START, seq: 0, timers: new Map() };

function addTimer(fn, ms, args, every) {
  const id = ++clock.seq;
  const wait = Math.max(1, Number(ms) || 0);
  const timer = { id, at: clock.now + wait, seq: id, fn, args, every: every ? wait : null };
  clock.timers.set(id, timer);
  const handle = {
    ref: () => handle,
    unref: () => handle,
    hasRef: () => true,
    refresh: () => {
      timer.at = clock.now + wait;
      timer.seq = ++clock.seq;
      clock.timers.set(id, timer);
      return handle;
    },
    [Symbol.toPrimitive]: () => id,
  };
  return handle;
}
const clearTimer = (handle) => {
  if (handle !== null && handle !== undefined) clock.timers.delete(Number(handle));
};

/** Lets everything that can go on without time passing go on. Nothing here waits for the outside, so a few turns are all it takes. */
async function settle() {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => real.setImmediate(resolve));
}

function nextTimer() {
  let next = null;
  for (const t of clock.timers.values()) if (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq)) next = t;
  return next;
}

async function fire(timer) {
  clock.now = Math.max(clock.now, timer.at);
  if (timer.every === null) clock.timers.delete(timer.id);
  else {
    timer.at = clock.now + timer.every;
    timer.seq = ++clock.seq;
  }
  timer.fn(...timer.args);
  await settle();
}

/** Moves the clock, running every timer on the way in its turn. */
export async function pass(ms) {
  const until = clock.now + ms;
  await settle();
  for (let t = nextTimer(); t && t.at <= until; t = nextTimer()) await fire(t);
  clock.now = until;
  await settle();
}

/** The machine sleeps: the time is gone and every timer is late once. What takes hours of ticks to wait for costs nothing this way. */
export function sleep(ms) {
  clock.now += ms;
  return pass(0);
}

/** Waits for a promise, letting time pass only while it is not done. */
export async function when(promise, what = "a promise", limitMs = 3_600_000) {
  let done = false;
  const settled = promise.finally(() => (done = true));
  settled.catch(() => {});
  const until = clock.now + limitMs;
  await settle();
  while (!done) {
    const t = nextTimer();
    if (!t || t.at > until) throw new Error(`${what} never ends`);
    await fire(t);
  }
  return settled;
}

/** The process is gone: its timers never fire. */
export const dropTimers = () => clock.timers.clear();
export const now = () => clock.now;

// ---------------- the record ----------------

export const record = { trace: [], calls: {}, requests: {}, api: [] };
const count = (map, key) => (map[key] = (map[key] ?? 0) + 1);
const plain = (value) =>
  JSON.parse(
    JSON.stringify(value, (_k, v) =>
      typeof v === "bigint"
        ? `${v}n`
        : v instanceof Uint8Array || v?.type === "Buffer"
          ? `bytes:${crypto
              .createHash("sha256")
              .update(Buffer.from(v.data ?? v))
              .digest("hex")
              .slice(0, 16)}`
          : v,
    ) ?? "null",
  );
export const note = (what, detail) => record.trace.push({ at: clock.now - START, what, ...(detail === undefined ? {} : { detail: plain(detail) }) });

// ---------------- the database ----------------

/** Called around every write; a scenario that kills the process throws from it. */
export const onWrite = { before: null, after: null, exec: null };

function watchDatabase() {
  const WRITE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;
  const written = new WeakMap();
  /** A statement's text when it writes, else null: statements are kept and used thousands of times. */
  const writeOf = (statement) => {
    let sql = written.get(statement);
    if (sql === undefined) {
      sql = WRITE.test(statement.sourceSQL) ? statement.sourceSQL.trim().replace(/\s+/g, " ") : null;
      written.set(statement, sql);
    }
    return sql;
  };
  for (const method of ["run", "get", "all", "iterate"]) {
    const original = StatementSync.prototype[method];
    StatementSync.prototype[method] = function (...args) {
      const sql = writeOf(this);
      if (sql === null) return original.apply(this, args);
      onWrite.before?.();
      const result = original.apply(this, args);
      note(`db ${sql}`, args);
      onWrite.after?.();
      return result;
    };
  }
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    const word = /^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.exec(sql)?.[1];
    if (word) {
      onWrite.exec?.(word.toUpperCase());
      note(`db ${word.toUpperCase()}`);
    }
    // Nothing here has to survive a power cut.
    return exec.call(this, sql.replace(/PRAGMA synchronous = FULL/i, "PRAGMA synchronous = OFF"));
  };
}

// ---------------- the network ----------------

/** What answers a request, by host; a host without one is unreachable. */
export const hosts = new Map();

async function request(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const method = init?.method ?? "GET";
  count(record.requests, `${method} ${url.host}${url.pathname.replace(/0x[0-9a-f]{40,}|[1-9A-HJ-NP-Za-km-z]{32,}/g, "*")}`);
  note(`request ${method} ${url.href}`, init?.body === undefined ? undefined : String(init.body));
  const answer = hosts.get(url.host)?.({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
  await new Promise((resolve) => setTimeout(resolve, 30));
  if (answer === undefined) throw new TypeError("fetch failed");
  return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
}

// ---------------- chains ----------------

const WATCHED =
  /^(getBalance|getWalletBalances|getHead|getSafeHeight|scanDeposits|getScannedBalance|quote|build\w+|simulate|sign|broadcast|getTxStatus|provesNeverLanded|estimate\w+|accountSetupCost|analyzeToken|getTokenMeta)$/;
/** The calls whose order matters are written down one by one; the others are counted. */
const ORDERED = /^(quote|build\w+|simulate|sign|broadcast|getTxStatus|provesNeverLanded)$/;

/** `hooks`: functions run around a call, `{ method, phase: "before" | "after", at: which call of the method, run }`. */
export const hooks = [];
const seen = {};

async function runHooks(chain, method, phase, n, context) {
  for (const h of [...hooks])
    if (h.method === method && h.phase === phase && (h.chain ?? chain) === chain && (h.at === undefined || h.at === n)) await h.run(context);
}
/** Runs `fn` at the next call of `method` (or the `skip`th after it). */
export function onNext(method, phase, fn, skip = 0) {
  const hook = {
    method,
    phase,
    run: async (context) => {
      if (skip-- > 0) return;
      hooks.splice(hooks.indexOf(hook), 1);
      await fn(context);
    },
  };
  hooks.push(hook);
}

/**
 * How long a chain takes to answer. `none`: at once, so that steps on different wallets mix as closely as the code lets them; `even`: as
 * long every time, so that they go in step; `uneven`: from the seed.
 */
export const latency = { mode: "none", random: randomFrom(1) };
async function travel(method) {
  if (latency.mode === "none") return;
  const ms = latency.mode === "even" ? 40 : 5 + Math.floor(latency.random() * (method === "quote" ? 400 : 120));
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Watches a driver of the simulator: what the engine asks of the chain, in which order, and what it is told. */
export function watchDriver(driver, alive = () => true) {
  const never = new Promise(() => {});
  let inside = 0;
  for (let proto = Object.getPrototypeOf(driver); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
    for (const method of Object.getOwnPropertyNames(proto)) {
      if (!WATCHED.test(method) || Object.hasOwn(driver, method)) continue;
      const original = driver[method];
      driver[method] = async (...args) => {
        // What the simulator asks of itself is not a request.
        if (inside > 0) return original.apply(driver, args);
        const name = `${driver.chain}.${method}`;
        count(record.calls, name);
        seen[name] = (seen[name] ?? 0) + 1;
        const nth = seen[name];
        const context = { args, driver };
        await runHooks(driver.chain, method, "before", nth, context);
        await travel(method);
        if (!alive()) return never;
        let result;
        let error = null;
        if (context.instead) {
          result = await context.instead();
        } else {
          inside++;
          // The simulator does not wait for anything, so nothing else gets in between the two lines.
          const running = original.apply(driver, args);
          inside--;
          try {
            result = await running;
          } catch (err) {
            error = err;
          }
        }
        if (ORDERED.test(method))
          note(`chain ${name}`, { args: args.map((a) => (a instanceof Uint8Array ? "key" : a)), result: error ? `${error.name}: ${error.message}` : result });
        await travel(method);
        await runHooks(driver.chain, method, "after", nth, context);
        if (!alive()) return never;
        if (error) throw error;
        return result;
      };
    }
  return driver;
}

// ---------------- all of it ----------------

let random = randomFrom(1);

/** A new world: the clock at its start, nothing recorded, the random numbers from the beginning. */
export function reset({ seed, latencyMode }) {
  random = randomFrom(seed);
  latency.mode = latencyMode;
  latency.random = randomFrom(seed + 1);
  clock.now = START;
  clock.seq = 0;
  clock.timers.clear();
  hooks.length = 0;
  hosts.clear();
  for (const key of Object.keys(seen)) delete seen[key];
  Object.assign(record, { trace: [], calls: {}, requests: {}, api: [] });
}

export function install(options) {
  reset(options);

  globalThis.Date = class extends real.Date {
    constructor(...args) {
      if (args.length === 0) super(clock.now);
      else super(...args);
    }
    static now() {
      return clock.now;
    }
  };
  performance.now = () => clock.now - START;
  Object.assign(globalThis, {
    setTimeout: (fn, ms, ...args) => addTimer(fn, ms, args, false),
    setInterval: (fn, ms, ...args) => addTimer(fn, ms, args, true),
    clearTimeout: clearTimer,
    clearInterval: clearTimer,
    fetch: request,
  });
  // A request's own time limit: nothing here takes long enough to reach one.
  AbortSignal.timeout = () => new AbortController().signal;

  Math.random = () => random();
  const bytes = (n) => Buffer.from(Array.from({ length: n }, () => Math.floor(random() * 256)));
  const uuid = () => {
    const b = bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    return b.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  };
  crypto.randomBytes = (n, done) => (done ? done(null, bytes(n)) : bytes(n));
  crypto.randomUUID = uuid;
  crypto.randomFillSync = (buffer) => {
    buffer.set(bytes(buffer.length));
    return buffer;
  };
  crypto.randomInt = (min, max) => (max === undefined ? Math.floor(random() * min) : min + Math.floor(random() * (max - min)));
  // The master password's cost is real time and nothing else.
  crypto.scrypt = (password, salt, length, options, done) => {
    const key = real.scryptSync(password, salt, length, { ...options, N: 2 ** 10 });
    process.nextTick(done, null, key);
  };
  globalThis.crypto.getRandomValues = (array) => {
    new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(bytes(array.byteLength));
    return array;
  };
  globalThis.crypto.randomUUID = uuid;
  syncBuiltinESMExports();
  watchDatabase();
}
