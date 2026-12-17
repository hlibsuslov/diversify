import { CHAINS, type ChainKey } from "@diversify/shared";

/*
 * Settings › Advanced: the deposit age limit and the confirmations per chain, as the engine reads them.
 *
 * Confirmations (apps/server/src/chains/registry.ts):
 * - EVM: a deposit counts once `confirmations` blocks sit on top of the block that holds it (the driver scans up to
 *   head - N, evm/driver.ts getSafeHeight). 0 counts it in the block it lands in.
 * - Solana: the number picks a commitment level, not a block count: 2 or more waits for "finalized", 0 or 1 for "confirmed".
 * - Simulator: the number is not read; its deposits count at once (chains/mock getSafeHeight = head).
 * A change resets the chain drivers (routes-admin PATCH /settings), so it applies to deposits still waiting as well.
 */

/**
 * Typical time between blocks, in ms, for the chains that count blocks. An estimate only: a missed slot or a slow node makes
 * a real wait longer. A chain missing here gets no estimate rather than a guessed one.
 */
export const BLOCK_TIME_MS: Partial<Record<ChainKey, number>> = {
  // Proof of stake: one slot every 12 s (ethereum.org, "Blocks"); Sepolia runs the same consensus rules.
  ethereum: 12_000,
  sepolia: 12_000,
  // BEP-619, Fermi hard fork (BNB Chain docs, January 2026): 0.45 s blocks; forks reach the testnet first.
  bsc: 450,
  "bsc-testnet": 450,
};

/**
 * Solana: a block is "confirmed" once a supermajority voted for it, about a second after it is produced, and "finalized" once
 * 31 or more confirmed blocks are built on it: 32 slots of ~400 ms, about 13 s (Solana docs, "Commitment" and "Slots").
 */
const SOLANA_WAIT_SEC = { confirmed: 1, finalized: 13 } as const;

export type SolanaLevel = keyof typeof SOLANA_WAIT_SEC;

/** The commitment a Solana confirmations number stands for (registry.ts: `confirmations > 1 ? "finalized" : "confirmed"`). */
export function solanaLevel(confirmations: number): SolanaLevel {
  return confirmations > 1 ? "finalized" : "confirmed";
}

/** The number to save for a level: the current one when it already means that level, otherwise the smallest that does. */
export function confirmationsForLevel(current: number, level: SolanaLevel): number {
  if (Number.isInteger(current) && solanaLevel(current) === level) return current;
  return level === "finalized" ? 2 : 1;
}

/** How a chain turns its confirmations number into a wait. */
export type ConfirmationRule = "blocks" | "commitment" | "instant";

export function confirmationRule(chain: ChainKey): ConfirmationRule {
  const kind = CHAINS[chain].kind;
  return kind === "evm" ? "blocks" : kind === "solana" ? "commitment" : "instant";
}

export type ConfirmationEstimate =
  /** About this many whole seconds after the deposit's block. */
  | { kind: "seconds"; seconds: number }
  | { kind: "underSecond" }
  /** 0 on a block chain: counted in the block it lands in. */
  | { kind: "inBlock" }
  /** The simulator: no blocks to wait for. */
  | { kind: "instant" }
  /** No known block time, or the number can't be read: say nothing rather than guess. */
  | { kind: "unknown" };

export const MAX_CONFIRMATIONS = 200;

/** The predicted wait for a number of confirmations on a chain, counted from the block that holds the deposit. */
export function confirmationEstimate(chain: ChainKey, confirmations: number): ConfirmationEstimate {
  const rule = confirmationRule(chain);
  if (rule === "instant") return { kind: "instant" };
  if (!Number.isInteger(confirmations) || confirmations < 0 || confirmations > MAX_CONFIRMATIONS) return { kind: "unknown" };
  if (rule === "commitment") return { kind: "seconds", seconds: SOLANA_WAIT_SEC[solanaLevel(confirmations)] };
  const blockMs = BLOCK_TIME_MS[chain];
  if (blockMs === undefined) return { kind: "unknown" };
  if (confirmations === 0) return { kind: "inBlock" };
  const ms = confirmations * blockMs;
  return ms < 1000 ? { kind: "underSecond" } : { kind: "seconds", seconds: Math.round(ms / 1000) };
}

/**
 * Numbers the server takes but does not keep: confirmations saved while they equalled the old, too-shallow defaults are read
 * back as the current default (apps/server/src/db/store.ts, OLD_DEFAULT_CONFIRMATIONS). Saving one would silently change nothing.
 */
export const REPLACED_CONFIRMATIONS: Partial<Record<ChainKey, number>> = { ethereum: 3, bsc: 5 };

export type ConfirmationsCheck = { kind: "ok"; value: number } | { kind: "range" } | { kind: "replaced"; fallback: number };

/** A typed confirmations number as the server's settings schema accepts it: a whole number from 0 to 200. */
export function checkConfirmations(chain: ChainKey, text: string): ConfirmationsCheck {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { kind: "range" };
  const value = Number(trimmed);
  if (value > MAX_CONFIRMATIONS) return { kind: "range" };
  if (REPLACED_CONFIRMATIONS[chain] === value) return { kind: "replaced", fallback: CHAINS[chain].defaultConfirmations };
  return { kind: "ok", value };
}

/** One step of the stepper, kept inside 0–200; an unreadable value starts from the chain's default. */
export function stepConfirmations(chain: ChainKey, text: string, delta: 1 | -1): string {
  const trimmed = text.trim();
  const current = /^\d+$/.test(trimmed) ? Number(trimmed) : CHAINS[chain].defaultConfirmations;
  return String(Math.min(MAX_CONFIRMATIONS, Math.max(0, current + delta)));
}

// ---------------- deposit age ----------------

export type DurationUnit = "day" | "hour" | "minute" | "second";

export const UNIT_SECONDS: Record<DurationUnit, number> = { day: 86_400, hour: 3_600, minute: 60, second: 1 };
const UNITS_LARGEST_FIRST: readonly DurationUnit[] = ["day", "hour", "minute", "second"];

/** The units a deposit age can be typed in, smallest first. */
export const AGE_UNITS: readonly DurationUnit[] = ["second", "minute", "hour", "day"];

/** SettingsPatch: maxDepositAgeSec is a whole number of seconds, at least 60. */
export const MIN_DEPOSIT_AGE_SEC = 60;

/** A whole number of seconds split into days, hours, minutes and seconds, zero parts left out: 90 061 → 1 d 1 h 1 min 1 s. */
export function durationParts(seconds: number): { unit: DurationUnit; count: number }[] {
  let rest = Math.max(0, Math.round(seconds));
  const parts: { unit: DurationUnit; count: number }[] = [];
  for (const unit of UNITS_LARGEST_FIRST) {
    const count = Math.floor(rest / UNIT_SECONDS[unit]);
    rest -= count * UNIT_SECONDS[unit];
    if (count > 0) parts.push({ unit, count });
  }
  return parts.length > 0 ? parts : [{ unit: "second", count: 0 }];
}

/** The largest unit that shows a number of seconds as a whole number: 86 400 → day, 5 400 → minute, 61 → second. */
export function ageUnitFor(seconds: number): DurationUnit {
  return UNITS_LARGEST_FIRST.find((u) => seconds > 0 && seconds % UNIT_SECONDS[u] === 0) ?? "second";
}

export type AgeInput =
  | { kind: "ok"; seconds: number }
  | { kind: "empty" }
  /** Not a whole number of the chosen unit (a fraction, a sign, letters). */
  | { kind: "notWhole" }
  | { kind: "belowMin" }
  /** Beyond what a number of seconds can hold exactly. */
  | { kind: "tooLarge" };

/** What a typed age means in seconds. Whole units only, so the value saved is exactly the one shown. */
export function parseAge(text: string, unit: DurationUnit): AgeInput {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  if (!/^\d+$/.test(trimmed)) return { kind: "notWhole" };
  const seconds = Number(trimmed) * UNIT_SECONDS[unit];
  if (!Number.isSafeInteger(seconds)) return { kind: "tooLarge" };
  if (seconds < MIN_DEPOSIT_AGE_SEC) return { kind: "belowMin" };
  return { kind: "ok", seconds };
}

/**
 * The typed age shown in another unit: the same period, exactly. Null when the period is not a whole number of that unit
 * (the unit can't be picked then). Text that is not a valid age yet keeps its digits and only changes unit.
 */
export function convertAge(text: string, from: DurationUnit, to: DurationUnit): string | null {
  const parsed = parseAge(text, from);
  if (parsed.kind !== "ok") return text;
  return parsed.seconds % UNIT_SECONDS[to] === 0 ? String(parsed.seconds / UNIT_SECONDS[to]) : null;
}
