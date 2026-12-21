/**
 * Which program failed a simulated Solana transaction, and what that means for a buy. A custom error code means nothing without its
 * program: Solana reports a failure inside a cross-program call (a DEX inside a Jupiter route) at the outer instruction's index with the
 * inner program's code, so "Instruction 3: custom program error: 0x1772" may be Jupiter's or any DEX's. The program is read from the
 * simulation's logs: the first "Program <id> failed: ..." line is the innermost call that failed (the callers' lines follow it).
 */

export const JUPITER_V6 = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";

/**
 * Jupiter Swap program errors as Jupiter documents them (developers.jup.ag, Common Errors) and, for 6015, 6016 and 6020 to 6022, as the
 * program's own IDL names them on chain (read 2026-12-21); others are not guessed. A 6020 seen in a swap was a venue's own error, not
 * Jupiter's, in all 5 of 8,000 transactions read that day: Meteora DLMM Pro, NotConsumingFullAmountIn.
 */
const JUPITER_ERRORS: Record<number, { name: string; kind: SwapFailureKind }> = {
  6001: { name: "SlippageToleranceExceeded", kind: "slippage" },
  6008: { name: "NotEnoughAccountKeys", kind: "route" },
  6014: { name: "IncorrectTokenProgramID", kind: "token_account" },
  6015: { name: "TokenProgramNotProvided", kind: "token_account" },
  6016: { name: "SwapNotSupported", kind: "route" },
  6017: { name: "ExactOutAmountNotMatched", kind: "slippage" },
  6020: { name: "InvalidProgramAuthority", kind: "route" },
  6021: { name: "InvalidOutputTokenAccount", kind: "token_account" },
  6022: { name: "InvalidFeeWallet", kind: "route" },
  6024: { name: "InsufficientFunds", kind: "funds" },
  6025: { name: "InvalidTokenAccount", kind: "token_account" },
};

/**
 * - slippage: the price moved past the quote's minimum; a fresh quote may pass (the owner's slippage is never raised for it).
 * - route: a venue inside the route failed (a pool moved out of range, an account changed); another quote or route may pass.
 * - token_account: a token account is not what the swap expects (Token-2022 program, uninitialized); retrying the same can't help.
 * - funds: the wallet can't pay the amount, the fee or the rent.
 * - unknown: the program or code isn't known.
 */
export type SwapFailureKind = "slippage" | "route" | "token_account" | "funds" | "unknown";

export interface ProgramFailure {
  /** The program that failed, when the logs say. */
  programId: string | null;
  /** Its custom error code (decimal), when it is one. */
  code: number | null;
  /** The outer instruction's index, when the error names it. */
  instruction: number | null;
  /** The documented name of the error, when there is one. */
  name: string | null;
  kind: SwapFailureKind;
  /** The failed program as the venue the aggregator names it ("Whirlpool"), when it is one. */
  venue?: string;
}

const FAILED = /^Program (\w{32,44}) failed: (.*)$/;
const CUSTOM = /custom program error: (0x[0-9a-f]+|\d+)/i;

function customCode(text: string): number | null {
  const m = CUSTOM.exec(text);
  if (!m) return null;
  return m[1]!.startsWith("0x") ? Number.parseInt(m[1]!, 16) : Number(m[1]);
}

/** Reads the failure out of the error text (Jupiter's simulationError or the RPC's) and, when there are any, the simulation's logs. */
export function programFailure(error: string, logs: readonly string[] = []): ProgramFailure {
  const ix = /Instruction (\d+)/i.exec(error);
  let programId: string | null = null;
  let code = customCode(error);
  for (const line of logs) {
    const m = FAILED.exec(line);
    if (!m) continue;
    programId = m[1]!;
    code = customCode(m[2]!) ?? code;
    break;
  }
  const known = programId === JUPITER_V6 && code !== null ? JUPITER_ERRORS[code] : undefined;
  const kind: SwapFailureKind = known
    ? known.kind
    : /insufficient (funds|lamports)/i.test(`${error} ${logs.join(" ")}`)
      ? "funds"
      : programId !== null && programId !== JUPITER_V6 && code !== null
        ? "route" // a venue's own error inside the route
        : "unknown";
  return { programId, code, instruction: ix ? Number(ix[1]) : null, name: known?.name ?? null, kind };
}

/** A swap the aggregator or the node simulated and that fails, with what failed. */
export class SwapSimulationError extends Error {
  readonly failure: ProgramFailure;
  constructor(prefix: string, error: string, failure: ProgramFailure) {
    const who =
      failure.programId === null
        ? failure.kind === "slippage"
          ? "the swap"
          : "an unknown program"
        : failure.programId === JUPITER_V6
          ? `Jupiter${failure.name ? ` (${failure.name})` : ""}`
          : `the venue program ${failure.venue ? `${failure.venue} ` : ""}${failure.programId}`;
    const code = failure.code === null ? "" : `, error ${failure.code} (0x${failure.code.toString(16)})`;
    super(`${prefix}: ${who} failed${code}. ${MEANING[failure.kind]} [${error}]`);
    this.name = "SwapSimulationError";
    this.failure = failure;
  }
}

const MEANING: Record<SwapFailureKind, string> = {
  slippage: "The price moved past the quote's minimum; a fresh quote is tried, the slippage limit stays as set.",
  route: "A venue inside the route failed (its pool or accounts changed since the quote); a fresh quote is tried.",
  token_account: "A token account is not what the swap expects; trying the same buy again can't help.",
  funds: "The wallet can't pay the amount, the network fee or the account deposit.",
  unknown: "The cause isn't known; a fresh quote is tried a few times.",
};
