import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RELAY_CHAIN_INFO, RELAY_CHAINS, type RelayChain, type RelayMove } from "../../src/chains/relay/contracts.ts";
import type { ExpectedRelayMove } from "../../src/chains/relay/checks.ts";
import { relayOrderId } from "../../src/chains/relay/order.ts";
import type { RelayEvmTx, RelayQuote, RelaySolanaInstruction, RelaySolanaTx } from "../../src/chains/relay/schema.ts";

/**
 * Real, read-only answers of Relay's `POST /quote/v2` (keyless), recorded 2026-12-18 with public exchange hot wallets as user and
 * recipient (never an address of this repository or its owner); each file keeps the request it was recorded with. Nothing was signed.
 *
 * `relay-v3/` holds what `POST /quote/v3` would answer for the same eight, derived by Relay's migration guide, NOT recorded (its README).
 */
const DIR = join(import.meta.dirname, "../fixtures/relay");
const DIR_V3 = join(import.meta.dirname, "../fixtures/relay-v3");

export interface RelayFixture {
  name: string;
  recordedAt: string;
  /** Set on the v3 files: derived from the recorded v2 file named by `derivedFrom`, not recorded. */
  derived?: boolean;
  derivedFrom?: string;
  request: {
    user: string;
    originChainId: number;
    destinationChainId: number;
    originCurrency: string;
    destinationCurrency: string;
    recipient: string;
    refundTo: string;
    tradeType: string;
    amount: string;
    slippageTolerance: string;
    includeProtocolData?: boolean;
  };
  response: unknown;
}

function load(dir: string): RelayFixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ name: f.replace(/\.json$/, ""), ...(JSON.parse(readFileSync(join(dir, f), "utf8")) as Omit<RelayFixture, "name">) }));
}

export const loadFixtures = (): RelayFixture[] => load(DIR);
/** The derived v3 answers, same names as the recorded ones. */
export const loadV3Fixtures = (): RelayFixture[] => load(DIR_V3);
export const v3Fixture = (name: string): RelayFixture => {
  const hit = loadV3Fixtures().find((f) => f.name === name);
  if (!hit) throw new Error(`No v3 fixture ${name}`);
  return hit;
};

export function fixture(name: string): RelayFixture {
  const hit = loadFixtures().find((f) => f.name === name);
  if (!hit) throw new Error(`No fixture ${name}`);
  return hit;
}

function chainOfRelayId(id: number): RelayChain {
  const chain = RELAY_CHAINS.find((c) => RELAY_CHAIN_INFO[c].relayChainId === id);
  if (!chain) throw new Error(`Unknown Relay chain id ${id}`);
  return chain;
}

/** What was asked, as the engine would describe it. */
export function moveOf(f: RelayFixture): RelayMove {
  return {
    originChain: chainOfRelayId(f.request.originChainId),
    destChain: chainOfRelayId(f.request.destinationChainId),
    originCurrency: f.request.originCurrency,
    destCurrency: f.request.destinationCurrency,
    amount: BigInt(f.request.amount),
    user: f.request.user,
    recipient: f.request.recipient,
    refundTo: f.request.refundTo,
  };
}

/** The unix second the fixture was recorded at: the quote is as young as it gets. */
export function recordedSec(f: RelayFixture): number {
  return Math.floor(Date.parse(f.recordedAt) / 1000);
}

export function expectedFor(f: RelayFixture, over: Partial<ExpectedRelayMove> = {}): ExpectedRelayMove {
  return { ...moveOf(f), maxFeePct: 1, ownGasUsd: 0, coinUsd: 58, now: recordedSec(f), ...over };
}

/** A deep copy of the recorded answer, to be bent by a test. */
export function cloneQuote(f: RelayFixture): RelayQuote {
  return structuredClone(f.response) as RelayQuote;
}

export const orderOf = (q: RelayQuote) => {
  const proto = q.protocol;
  if (!proto) throw new Error("fixture has no order");
  return proto.v2.orderData;
};

export function evmTx(q: RelayQuote, id: "approve" | "deposit"): RelayEvmTx {
  const step = q.steps.find((s) => s.id === id);
  const data = step?.items[0]?.data;
  if (!data || !("to" in data)) throw new Error(`fixture has no EVM ${id} step`);
  return data;
}

export function solanaTx(q: RelayQuote): RelaySolanaTx {
  const data = q.steps[0]?.items[0]?.data;
  if (!data || !("instructions" in data)) throw new Error("fixture has no Solana transaction");
  return data;
}

export function relayInstruction(q: RelayQuote): RelaySolanaInstruction {
  const ix = solanaTx(q).instructions.find((i) => i.programId === "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2");
  if (!ix) throw new Error("fixture has no Relay instruction");
  return ix;
}

/**
 * Makes a bent quote consistent again, the way a forger would: recomputes the order id from the (changed) order and writes it where the
 * deposit carries it, so the only thing wrong with the quote is what the test changed.
 */
export function reseal(q: RelayQuote): RelayQuote {
  const proto = q.protocol?.v2;
  if (!proto) throw new Error("no order to reseal");
  const id = relayOrderId(proto.orderData);
  proto.orderId = id;
  const deposit = q.steps.find((s) => s.id === "deposit")?.items[0]?.data;
  if (deposit && "to" in deposit) deposit.data = `0x${deposit.data.slice(2, -64)}${id.slice(2)}`;
  if (deposit && "instructions" in deposit) {
    const ix = deposit.instructions.find((i) => i.programId === "99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2");
    if (ix) ix.data = `${ix.data.slice(0, -64)}${id.slice(2)}`;
  }
  return q;
}
