import { DEFAULT_CROSS_CHAIN, type ChainKey } from "@diversify/shared";
import { vi } from "vitest";
import { IrisClient, type FetchLike } from "../../src/chains/cctp/iris.ts";
import type { BurnReceipt, ChainDriver, PreparedTx, ReadOptions, SecretKey, SignOptions, SignedTx, TxStatus } from "../../src/chains/types.ts";
import { openDb } from "../../src/db/db.ts";
import { Store, type WalletRow } from "../../src/db/store.ts";
import { BridgeEngine } from "../../src/engine/bridge.ts";
import { CctpAdapter } from "../../src/engine/bridge-cctp.ts";
import { EventBus } from "../../src/db/events.ts";
import { laneClaims } from "../../src/engine/lane-claims.ts";
import { AMOUNT, DST_KEY, DST_WALLET, SRC_KEY, SRC_WALLET, TABLE, burnMessage } from "./helpers.ts";

/**
 * A pretend EVM chain: it signs, "broadcasts" and reports on transactions the test decides about. Nothing leaves the process;
 * the transactions it holds are the real calldata the adapter built.
 */
export class FakeChain {
  readonly signed: { tx: PreparedTx; signed: SignedTx }[] = [];
  readonly sent: string[] = [];
  statuses = new Map<string, TxStatus>();
  allowance = 0n;
  usedNonce = false;
  receipts = new Map<string, BurnReceipt>();
  native = 10n ** 18n;
  broadcastError: Error | null = null;
  statusError: Error | null = null;
  simulateError: Error | null = null;
  /** Runs right after a transaction is signed, before the engine stores it (a switch flipped while the key was in use). */
  afterSign: (() => void) | null = null;
  /** Runs while sign() reads the nonce and the gas, before the key signs. */
  whileReading: (() => void) | null = null;
  simulation: { ok: boolean; error: string | null } = { ok: true, error: null };
  /** What each simulation and each signature was asked to read at, and to sign above. */
  readonly readAt: (ReadOptions | undefined)[] = [];
  readonly signedWith: (SignOptions | undefined)[] = [];
  private n = 0;

  driver(): ChainDriver {
    return {
      kind: "evm",
      getBalance: async () => this.native,
      getSafeHeight: async () => 100n,
      estimateSwapFee: async () => 1_000n,
      simulate: async (_tx: PreparedTx, _wallet: string, opts?: ReadOptions) => {
        this.readAt.push(opts);
        if (this.simulateError) throw this.simulateError;
        return { ...this.simulation, fee: 1n, amountOut: null };
      },
      sign: async (tx: PreparedTx, _key: SecretKey, opts?: SignOptions) => {
        this.signedWith.push(opts);
        this.whileReading?.();
        opts?.beforeSign?.();
        const nonce = this.n++;
        const signed: SignedTx = {
          hash: `0x${(nonce + 1).toString(16).padStart(2, "0")}${"ee".repeat(31)}`,
          raw: JSON.stringify({ nonce, payload: tx.payload }),
          validity: { nonce },
        };
        this.signed.push({ tx, signed });
        this.afterSign?.();
        return signed;
      },
      broadcast: async (signed: SignedTx) => {
        this.sent.push(signed.hash);
        if (this.broadcastError) throw this.broadcastError;
      },
      getTxStatus: async (signed: SignedTx) => {
        if (this.statusError) throw this.statusError;
        return this.statuses.get(signed.hash) ?? { state: "pending" };
      },
      cctp: {
        allowance: async () => this.allowance,
        usedNonce: async () => this.usedNonce,
        burnReceipt: async (hash: string) => this.receipts.get(hash) ?? { state: "pending" },
      },
    } as unknown as ChainDriver;
  }

  confirm(hash: string, amountOut: bigint | null = null): void {
    this.statuses.set(hash, { state: "confirmed", fee: 10n, height: 100n, amountOut });
  }
  labels(): string[] {
    return this.signed.map((s) => s.tx.label);
  }
  last(): SignedTx {
    return this.signed[this.signed.length - 1]!.signed;
  }
}

export interface Circle {
  /** What Circle's attestation API answers for the burn, or null for "not found yet". */
  messages: { message: string; attestation: string; eventNonce: string; status: string }[] | null;
  fetch: FetchLike;
}

export function fakeCircle(): Circle {
  const circle: Circle = {
    messages: null,
    fetch: async (url) => {
      const fees = url.includes("/v2/burn/USDC/fees/");
      const status = fees || circle.messages ? 200 : 404;
      const body = fees
        ? [
            { finalityThreshold: 1000, minimumFee: 1 },
            { finalityThreshold: 2000, minimumFee: 0 },
          ]
        : circle.messages
          ? { messages: circle.messages }
          : { error: "Message not found for provided parameters" };
      const text = JSON.stringify(body);
      return { ok: status === 200, status, json: async () => body, text: async () => text };
    },
  };
  return circle;
}

export interface World {
  store: Store;
  src: FakeChain;
  dst: FakeChain;
  circle: Circle;
  bus: EventBus;
  engine: BridgeEngine;
  source: WalletRow;
  dest: WalletRow;
  clock: { now: number };
  vault: { unlocked: boolean; withSecret: ReturnType<typeof vi.fn> };
  executor: { exclusive: ReturnType<typeof vi.fn>; inFlight: ReturnType<typeof vi.fn>; tick: ReturnType<typeof vi.fn>; busy: boolean; flying: boolean };
  config: { allowLive: boolean };
  /** A fresh engine over the same database, as after a restart. */
  restart(): BridgeEngine;
  free: { amount: bigint };
}

export function world(opts: { enabled?: boolean; live?: boolean; table?: boolean } = {}): World {
  const store = new Store(openDb(":memory:"));
  const bus = new EventBus(store);
  const src = new FakeChain();
  const dst = new FakeChain();
  const circle = fakeCircle();
  const drivers = new Map<ChainKey, ChainDriver>([
    [SRC_KEY, src.driver()],
    [DST_KEY, dst.driver()],
  ]);
  const chains = { get: (c: ChainKey) => drivers.get(c)!, enabled: () => true };
  const adapter = new CctpAdapter({
    chains,
    ...(opts.table === false ? {} : { table: TABLE }),
    iris: () => new IrisClient("mainnet", { fetch: (url, init) => circle.fetch(url, init) }),
  });
  const source = store.insertWallet({ id: "w-src", chain: SRC_KEY, address: SRC_WALLET, label: "Source", role: "deposit", secret: new Uint8Array([1, 2, 3]) });
  const dest = store.insertWallet({
    id: "w-dst",
    chain: DST_KEY,
    address: DST_WALLET,
    label: "Destination",
    role: "deposit",
    secret: new Uint8Array([4, 5, 6]),
  });
  store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: opts.enabled ?? true }, tradingMode: opts.live === false ? "paper" : "live" });
  const clock = { now: Date.parse("2026-12-14T12:00:00.000Z") };
  const vault = {
    unlocked: true,
    withSecret: vi.fn(async (_sealed: Uint8Array, _aad: string, fn: (k: Uint8Array) => Promise<unknown>) => fn(new Uint8Array(32))),
  };
  const executor = {
    busy: false,
    flying: false,
    exclusive: vi.fn(async (_id: string, fn: () => Promise<unknown>): Promise<unknown> => (executor.busy ? null : fn())),
    inFlight: vi.fn(() => executor.flying),
    tick: vi.fn(async () => undefined),
  };
  const config = { allowLive: true };
  const free = { amount: 10n * AMOUNT };
  const make = () =>
    new BridgeEngine({
      store,
      chains,
      vault: vault as never,
      bus,
      config,
      adapter,
      // As the app works it out: what no pot claims, less what open bridges set aside (engine/lane-claims.ts).
      freeBalance: async (wl, asset) => free.amount - (laneClaims(store, wl.id).get(asset) ?? 0n),
      executor: executor as never,
      now: () => clock.now,
    });
  const w: World = { store, src, dst, circle, bus, engine: make(), source, dest, clock, vault, executor, config, free, restart: () => (w.engine = make()) };
  return w;
}

/** Circle's answer for the planned burn, attested. */
export function attestedMessage(over: Parameters<typeof burnMessage>[0] = {}): string {
  return burnMessage(over, true);
}
