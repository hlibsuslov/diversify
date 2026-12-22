import { findAssociatedTokenPda } from "@solana-program/token";
import { address, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type ReadonlyUint8Array, type Transaction } from "@solana/kit";
import { WSOL_MINT } from "./balances.ts";

/**
 * Checks a swap transaction returned by Jupiter before the wallet signs it. A compromised or spoofed aggregator
 * response must not be able to slip in a transfer, approval, authority change or account close that moves the
 * wallet's funds elsewhere: only the instruction shapes a Jupiter swap actually uses are accepted (verified against
 * live /swap responses), and every account that could receive value has to be the wallet itself.
 *
 * The Jupiter instruction is decoded as well (by Anchor discriminator, accounts by their IDL position): its source must be
 * the wallet's own, amounts and thresholds must match the intent, and its destination must be the wallet's own token account
 * (`plain`) or, when the swap pays a recipient other than the wallet (`direct`), the recipient's canonical one. What the
 * program then does with them is proven separately, by simulating exactly these bytes (driver.simulate).
 */
export const PROGRAMS = {
  computeBudget: "ComputeBudget111111111111111111111111111111",
  system: "11111111111111111111111111111111",
  token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  ata: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  memo: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  jupiter: "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
} as const;

const SYSTEM_TRANSFER = 2;
const TOKEN_CLOSE_ACCOUNT = 9;
const TOKEN_TRANSFER_CHECKED = 12;
const TOKEN_SYNC_NATIVE = 17;
const ATA_CREATE = 0;
const ATA_CREATE_IDEMPOTENT = 1;
const CB_REQUEST_HEAP = 1;
const CB_SET_LIMIT = 2;
const CB_SET_PRICE = 3;
const CB_SET_LOADED_DATA_LIMIT = 4;
const BASE_FEE_LAMPORTS = 5000n;
const DEFAULT_COMPUTE_UNITS = 200_000n;

/**
 * "unsupported": a form this guard cannot verify (an instruction it does not know, an account behind a lookup table);
 * the route itself may be fine. "unsafe": the transaction contradicts what was asked for.
 */
export type SwapGuardKind = "unsupported" | "unsafe";

export class SwapGuardError extends Error {
  readonly kind: SwapGuardKind;
  constructor(message: string, kind: SwapGuardKind = "unsafe") {
    super(message);
    this.name = "SwapGuardError";
    this.kind = kind;
  }
}

/** What any swap is allowed to do: at most `amountIn` of the input mint out of the wallet, a floor of `minOut` on the output. */
export interface PlainSwapIntent {
  inputMint: string;
  outputMint: string;
  amountIn: bigint;
  minOut: bigint;
}

/** What a direct-delivery swap is allowed to do: the wallet (A) pays the input, `recipient` (B) receives the output. */
export interface DirectSwapIntent extends PlainSwapIntent {
  recipient: string;
  /** Token program of the input mint: the wallet's source account is its associated account under this program. */
  inputTokenProgram: string;
  /** Token program of the output mint. */
  outputTokenProgram: string;
  /** The canonical associated token account of recipient/outputMint/outputTokenProgram; the only allowed destination. */
  destinationAta: string;
}

export interface SwapGuardOptions {
  wallet: string;
  /** Highest priority fee (lamports) this swap may pay; Jupiter was asked for at most this. */
  maxPriorityLamports: number;
  /** One of the two: a swap to the wallet itself, or one that pays a recipient. */
  plain?: PlainSwapIntent;
  direct?: DirectSwapIntent;
}

/**
 * Jupiter v6 instructions, from the program's IDL (jup-ag/jupiter-cpi) and checked against live /swap responses made with
 * `destinationTokenAccount` (api.jup.ag/swap/v1, December 2026): `route` for SPL outputs and `sharedAccountsRoute` for a
 * Token-2022 output; a swap to the wallet itself uses the same two (37 live responses, 2026-12-22). Only the ExactIn routes the
 * /swap API builds are known; ExactOut, token-ledger and every other instruction are "unsupported".
 * The arguments are parsed forward, the way Anchor reads them, because the program ignores bytes after the last argument:
 * [sharedAccountsRoute: id u8], routePlan (u32 count, then per step a `Swap` variant with its payload and percent, inputIndex,
 * outputIndex u8 each), inAmount u64, quotedOutAmount u64, slippageBps u16, platformFeeBps u8. The data has to end exactly there.
 * A step whose variant is not in SWAP_PAYLOAD_BYTES cannot be sized, so what follows it cannot be located: "unsupported".
 *
 * Accounts the wallet's funds depend on (authority, source, destinations, platform fee) must be static keys. The mints and
 * the token program are addressed through Jupiter's lookup tables in live responses; they are checked when static, and
 * otherwise left to the simulation, which shows what the recipient's account (of a fixed mint) really gained.
 */
interface JupiterLayout {
  name: string;
  discriminator: readonly number[];
  /** `sharedAccountsRoute` leads its arguments with a one-byte id. */
  hasId: boolean;
  minAccounts: number;
  authority: number;
  source: number;
  /** The recipient's token account (`destinationTokenAccount`). */
  destination: number;
  /**
   * `route` only: the user's own destination account. With `destinationTokenAccount` set Jupiter routes the output through the
   * wallet's own associated account for the output mint (opening it in the same transaction when it is missing) and hands it on.
   */
  userDestination?: number;
  sourceMint?: number;
  destinationMint: number;
  platformFee: number;
}
const ARGS_BYTES = 8 + 8 + 2 + 1;
const JUPITER_LAYOUTS: readonly JupiterLayout[] = [
  {
    name: "route",
    discriminator: [229, 23, 203, 151, 122, 227, 173, 42],
    hasId: false,
    minAccounts: 9,
    authority: 1,
    source: 2,
    userDestination: 3,
    destination: 4,
    destinationMint: 5,
    platformFee: 6,
  },
  {
    name: "sharedAccountsRoute",
    discriminator: [193, 32, 155, 51, 65, 214, 156, 129],
    hasId: true,
    minAccounts: 13,
    authority: 2,
    source: 3,
    destination: 6,
    sourceMint: 7,
    destinationMint: 8,
    platformFee: 9,
  },
];

/**
 * Payload bytes (after the one-byte tag) of the variants of Jupiter's `Swap` enum, from the program's on-chain IDL (Anchor IDL
 * account C88XWfp26heEmDkmfSzeXP7Fd7GQJ2j9dDTUsyiZbUTa of JUP6Lkb..., read December 2026): 229 variants, tags 0-228. The
 * recorded live responses use tags 17, 40, 156, 205 and 207, all in it. A variant in no list below has no payload.
 * Appending a variant is how the enum grows, so a tag past SWAP_VARIANTS is unknown and the plan is "unsupported" until this
 * table is extended from the new IDL.
 */
const SWAP_VARIANTS = 229;
const FIXED_PAYLOADS: ReadonlyArray<readonly [bytes: number, tags: readonly number[]]> = [
  // bool / Side / one-byte enum
  [
    1,
    [
      8, 12, 15, 16, 17, 18, 21, 23, 24, 27, 28, 39, 58, 60, 61, 64, 85, 89, 94, 95, 104, 106, 107, 110, 116, 117, 119, 121, 125, 127, 129, 132, 136, 141, 145,
      151, 152, 153, 160, 162, 164, 165, 166, 168, 170, 171, 172, 174, 177, 178, 181, 182, 184, 189, 192, 193, 194, 196, 197, 199, 203, 204, 205, 206, 208, 209,
      213, 215, 225, 226,
    ],
  ],
  [2, [71, 86, 155, 167, 187, 191]],
  [3, [42]],
  [4, [33, 41]],
  [5, [44, 45, 161]],
  [8, [81, 82, 159]],
  [9, [87, 118, 157]],
  [10, [43, 135]],
  [16, [29, 122, 207]],
  [17, [126]],
  [48, [123]],
  [57, [185]],
  [60, [227]],
  [65, [186]],
  [81, [190]],
];
/** RemainingAccountsInfo: u32 count, then (accounts_type u8, length u8) per slice. */
const SWAP_REMAINING_ACCOUNTS: ReadonlySet<number> = new Set([75, 210]);
/** bool, then Option<RemainingAccountsInfo>. */
const SWAP_BOOL_OPTIONAL_REMAINING_ACCOUNTS: ReadonlySet<number> = new Set([47, 103]);
/** Variable-length payloads this guard does not size: candidate lists (111, 146), RFQ bytes (120), an optional byte (183). */
const SWAP_UNSIZED: ReadonlySet<number> = new Set([111, 120, 146, 183]);
const SWAP_PAYLOAD_BYTES: ReadonlyMap<number, number> = new Map(FIXED_PAYLOADS.flatMap(([bytes, tags]) => tags.map((tag) => [tag, bytes] as const)));

/** Bytes of a RemainingAccountsInfo starting at `offset`; null when its count runs past the data. */
function remainingAccountsBytes(data: ReadonlyUint8Array, offset: number): number | null {
  const count = readU32(data, offset);
  if (count < 0 || count > data.length) return null;
  return 4 + 2 * count;
}

/** Payload bytes of the `Swap` variant `tag` whose payload starts at `offset`; null when the variant is unknown or has no size this guard knows. */
function swapPayloadBytes(data: ReadonlyUint8Array, tag: number, offset: number): number | null {
  if (tag >= SWAP_VARIANTS || SWAP_UNSIZED.has(tag)) return null;
  const fixed = SWAP_PAYLOAD_BYTES.get(tag);
  if (fixed !== undefined) return fixed;
  if (SWAP_REMAINING_ACCOUNTS.has(tag)) return remainingAccountsBytes(data, offset);
  if (SWAP_BOOL_OPTIONAL_REMAINING_ACCOUNTS.has(tag)) {
    const present = data[offset + 1];
    if (present === 0) return 2;
    if (present !== 1) return null;
    const info = remainingAccountsBytes(data, offset + 2);
    return info === null ? null : 2 + info;
  }
  return 0;
}

interface JupiterArgs {
  inAmount: bigint;
  quotedOut: bigint;
  slippageBps: bigint;
  platformFeeBps: number;
}

/** Reads the instruction's arguments from the front, as the program does, and requires them to end the data exactly. */
function parseJupiterArgs(data: ReadonlyUint8Array, layout: JupiterLayout): JupiterArgs {
  const unsupported = (why: string) => new SwapGuardError(`Jupiter ${layout.name}: ${why}`, "unsupported");
  let offset = 8 + (layout.hasId ? 1 : 0);
  const steps = readU32(data, offset);
  offset += 4;
  if (steps < 0 || steps > data.length) throw unsupported("the route plan does not fit the instruction data");
  for (let i = 0; i < steps; i++) {
    const tag = data[offset];
    const payload = tag === undefined ? null : swapPayloadBytes(data, tag, offset + 1);
    if (tag === undefined || payload === null) throw unsupported(`route step ${i + 1} uses a swap variant (${tag ?? "none"}) whose size is not known`);
    offset += 1 + payload + 3; // the tag, its payload, then percent, input index and output index
  }
  if (data.length - offset !== ARGS_BYTES)
    throw unsupported(`the arguments do not end the data (${data.length - offset} bytes follow the route plan, ${ARGS_BYTES} expected)`);
  return {
    inAmount: readU64(data, offset),
    quotedOut: readU64(data, offset + 8),
    slippageBps: BigInt(data[offset + 16]! | (data[offset + 17]! << 8)),
    platformFeeBps: data[offset + 18]!,
  };
}

/** Throws SwapGuardError when the transaction does anything a plain Jupiter swap for `wallet` would not. */
export async function assertSafeSwap(txBase64: string, opts: SwapGuardOptions): Promise<void> {
  await assertSafeSwapTransaction(getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)), opts);
}

/** The same check on an already decoded transaction, so a signer can validate and sign the very same bytes. */
export async function assertSafeSwapTransaction(tx: Pick<Transaction, "messageBytes">, opts: SwapGuardOptions): Promise<void> {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`, "unsupported");
  const keys = msg.staticAccounts.map(String);
  const wallet = opts.wallet;
  const direct = opts.direct;
  if (keys[0] !== wallet) throw new SwapGuardError("The wallet is not the fee payer");
  if (msg.header.numSignerAccounts !== 1) throw new SwapGuardError("The transaction needs signatures other than the wallet's");

  // Accounts referenced through lookup tables have indices past the static keys; for the checks below an account we
  // must identify (a recipient, an owner) has to be static, otherwise its identity can't be verified here.
  const at = (index: number | undefined): string | null => (index !== undefined && index < keys.length ? keys[index]! : null);
  const [wsolAta] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(WSOL_MINT), tokenProgram: address(PROGRAMS.token) });
  const intent = direct ?? opts.plain;
  const route = direct ? await expectedRouteAccounts(wallet, direct) : opts.plain ? await plainRouteAccounts(wallet, opts.plain) : null;
  const inputIsWsol = intent?.inputMint === WSOL_MINT;

  let limit = DEFAULT_COMPUTE_UNITS;
  let microLamports = 0n;
  let routes = 0;

  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = ins.data ?? new Uint8Array();
    const acc = ins.accountIndices ?? [];
    switch (program) {
      case PROGRAMS.computeBudget:
        if (data[0] === CB_SET_LIMIT) limit = BigInt(readU32(data, 1));
        else if (data[0] === CB_SET_PRICE) microLamports = readU64(data, 1);
        else if (direct && data[0] !== CB_REQUEST_HEAP && data[0] !== CB_SET_LOADED_DATA_LIMIT) {
          throw new SwapGuardError(`Unexpected compute-budget instruction ${data[0] ?? "?"}`, "unsupported");
        }
        break;
      case PROGRAMS.jupiter:
        // The wallet signs for the whole transaction, so the program can move any of its tokens: what it is told to move is checked.
        if (!intent || !route) throw new SwapGuardError("A Jupiter route without an approved swap to compare it with");
        routes++;
        checkJupiterRoute(data, acc, at, intent, route, wallet);
        break;
      case PROGRAMS.memo:
        break;
      case PROGRAMS.ata: {
        if (data.length > 0 && data[0] !== ATA_CREATE && data[0] !== ATA_CREATE_IDEMPOTENT) throw new SwapGuardError("Unexpected associated-token instruction");
        if (at(acc[0]) !== wallet || at(acc[2]) !== wallet) throw new SwapGuardError("Token account created for someone else");
        // Direct: the wallet may open its own wrapped-SOL account (SOL input) and its own account for the output mint, which
        // Jupiter routes the output through. The address is the associated account of the wallet and a mint, so the associated-token
        // program itself rejects a different mint or token program. The recipient's account is created by a separate
        // transaction of ours, never by what the aggregator built.
        if (direct && route && !((inputIsWsol && at(acc[1]) === wsolAta) || route.ownOutput.includes(at(acc[1]) ?? ""))) {
          throw new SwapGuardError("The swap creates a token account other than the wallet's own");
        }
        break;
      }
      case PROGRAMS.system: {
        if (readU32(data, 0) !== SYSTEM_TRANSFER) throw new SwapGuardError("Unexpected system instruction");
        if (at(acc[0]) !== wallet || at(acc[1]) !== wsolAta) throw new SwapGuardError("SOL transfer to an account other than the wallet's wrapped-SOL account");
        if (!intent || !inputIsWsol || readU64(data, 4) > intent.amountIn) throw new SwapGuardError("SOL transfer larger than the amount being swapped");
        break;
      }
      case PROGRAMS.token:
      case PROGRAMS.token2022: {
        if (data[0] === TOKEN_SYNC_NATIVE) {
          if (direct && (!inputIsWsol || program !== PROGRAMS.token || at(acc[0]) !== wsolAta))
            throw new SwapGuardError("Sync of an account other than the wallet's wrapped-SOL account");
          break;
        }
        if (data[0] === TOKEN_CLOSE_ACCOUNT) {
          if (at(acc[1]) !== wallet || at(acc[2]) !== wallet) throw new SwapGuardError("Account close sends the balance to someone else");
          if (direct && (!inputIsWsol || program !== PROGRAMS.token || at(acc[0]) !== wsolAta))
            throw new SwapGuardError("Close of an account other than the wallet's wrapped-SOL account");
          break;
        }
        throw new SwapGuardError(`Unexpected token instruction ${data[0] ?? "?"} (transfer/approve/authority changes are not allowed)`);
      }
      default:
        throw new SwapGuardError(`Unexpected program ${program ?? "?"}`);
    }
  }
  if (routes !== 1) throw new SwapGuardError(`Expected exactly one Jupiter route instruction, found ${routes}`, "unsupported");

  const priorityLamports = (microLamports * limit) / 1_000_000n;
  // Small headroom: Jupiter rounds the compute-unit price, and the limit it sizes by simulation varies a little.
  if (priorityLamports > BigInt(Math.ceil(opts.maxPriorityLamports * 1.25)) + 10_000n) {
    throw new SwapGuardError(`Priority fee ${priorityLamports} lamports is above the ${opts.maxPriorityLamports} allowed`);
  }
}

/** Each a set of allowed addresses: a plain swap does not know the mints' token programs, so it allows the account under either. */
interface ExpectedRouteAccounts {
  source: string[];
  /** The recipient's associated token account; for a plain swap the wallet's own, or none (`route` names it as the user's destination). */
  destination: string[];
  /** The wallet's own associated token account for the output mint. */
  ownOutput: string[];
}

async function plainRouteAccounts(wallet: string, plain: PlainSwapIntent): Promise<ExpectedRouteAccounts> {
  const own = (mint: string) =>
    Promise.all(
      [PROGRAMS.token, PROGRAMS.token2022].map(
        async (program) => (await findAssociatedTokenPda({ owner: address(wallet), mint: address(mint), tokenProgram: address(program) }))[0] as string,
      ),
    );
  const ownOutput = await own(plain.outputMint);
  return { source: await own(plain.inputMint), destination: ownOutput, ownOutput };
}

async function expectedRouteAccounts(wallet: string, direct: DirectSwapIntent): Promise<ExpectedRouteAccounts> {
  if (direct.outputMint === WSOL_MINT) throw new SwapGuardError("Wrapped or native SOL output cannot be delivered directly", "unsupported");
  const [source] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(direct.inputMint), tokenProgram: address(direct.inputTokenProgram) });
  const [destination] = await findAssociatedTokenPda({
    owner: address(direct.recipient),
    mint: address(direct.outputMint),
    tokenProgram: address(direct.outputTokenProgram),
  });
  if (destination !== direct.destinationAta) throw new SwapGuardError("The expected destination is not the recipient's canonical token account");
  const [ownOutput] = await findAssociatedTokenPda({
    owner: address(wallet),
    mint: address(direct.outputMint),
    tokenProgram: address(direct.outputTokenProgram),
  });
  return { source: [source], destination: [destination], ownOutput: [ownOutput] };
}

function checkJupiterRoute(
  data: ReadonlyUint8Array,
  acc: readonly number[],
  at: (index: number | undefined) => string | null,
  intent: PlainSwapIntent,
  expected: ExpectedRouteAccounts,
  wallet: string,
): void {
  const layout = JUPITER_LAYOUTS.find((l) => l.discriminator.every((byte, i) => data[i] === byte));
  if (!layout) throw new SwapGuardError(`Unsupported Jupiter instruction (discriminator ${[...data.subarray(0, 8)].join(",") || "none"})`, "unsupported");
  if (acc.length < layout.minAccounts) throw new SwapGuardError(`Jupiter ${layout.name} instruction has an unexpected shape`, "unsupported");

  // Accounts that decide who pays and who receives must be static keys: one behind a lookup table can't be identified here.
  const need = (position: number, label: string): string => {
    const key = at(acc[position]);
    if (key === null) throw new SwapGuardError(`${label} is addressed through a lookup table and cannot be verified`, "unsupported");
    return key;
  };

  if (need(layout.authority, "The transfer authority") !== wallet) throw new SwapGuardError(`Jupiter ${layout.name}: the transfer authority is not the wallet`);
  if (!expected.source.includes(need(layout.source, "The source account")))
    throw new SwapGuardError(`Jupiter ${layout.name}: the source is not the wallet's token account for the input mint`);
  const destination = need(layout.destination, "The destination account");
  // An optional account that is absent is encoded as the program's own id: the output then stays on the user destination, checked below.
  const paysOwn = expected.destination.some((d) => expected.ownOutput.includes(d));
  const staysOwn = paysOwn && layout.userDestination !== undefined && destination === PROGRAMS.jupiter;
  if (!staysOwn && !expected.destination.includes(destination))
    throw new SwapGuardError(`Jupiter ${layout.name}: the destination ${destination} is not the recipient's token account`);
  if (layout.userDestination !== undefined) {
    // The output goes through the wallet's own account for the mint, or straight to the recipient's; never through anyone else's.
    const own = need(layout.userDestination, "The user destination account");
    if (!expected.ownOutput.includes(own) && !expected.destination.includes(own))
      throw new SwapGuardError(`Jupiter ${layout.name}: the user destination ${own} is neither the wallet's nor the recipient's token account`);
  }
  const staticOrUnknown = (position: number): string | null => at(acc[position]);
  const sourceMint = layout.sourceMint === undefined ? null : staticOrUnknown(layout.sourceMint);
  if (sourceMint !== null && sourceMint !== intent.inputMint) throw new SwapGuardError(`Jupiter ${layout.name}: the source mint is not the input mint`);
  const destinationMint = staticOrUnknown(layout.destinationMint);
  if (destinationMint !== null && destinationMint !== intent.outputMint)
    throw new SwapGuardError(`Jupiter ${layout.name}: the destination mint is not the output mint`);
  if (need(layout.platformFee, "The platform fee account") !== PROGRAMS.jupiter)
    throw new SwapGuardError(`Jupiter ${layout.name}: a platform fee account is set`);

  const { inAmount, quotedOut, slippageBps, platformFeeBps } = parseJupiterArgs(data, layout);
  if (inAmount !== intent.amountIn) throw new SwapGuardError(`Jupiter ${layout.name}: swaps ${inAmount} instead of ${intent.amountIn}`);
  if (platformFeeBps !== 0) throw new SwapGuardError(`Jupiter ${layout.name}: a platform fee of ${platformFeeBps} bps is set`);
  if (slippageBps > 10_000n) throw new SwapGuardError(`Jupiter ${layout.name}: slippage of ${slippageBps} bps is out of range`);
  // The program enforces quotedOut x (1 - slippage). Jupiter rounds its own quoted minimum up and this figure down, so one unit of slack.
  const threshold = (quotedOut * (10_000n - slippageBps)) / 10_000n;
  if (threshold + 1n < intent.minOut)
    throw new SwapGuardError(`Jupiter ${layout.name}: enforces a minimum output of ${threshold}, below the ${intent.minOut} that was approved`);
}

export interface RecipientAccountIntent {
  wallet: string;
  recipient: string;
  mint: string;
  tokenProgram: string;
  ata: string;
  /** Highest priority fee (lamports) the transaction may carry. */
  maxPriorityLamports: number;
}

/**
 * The preparation transaction we build ourselves: it may do exactly one thing, create the recipient's associated token
 * account (idempotent, paid by the wallet), and nothing else.
 */
export async function assertSafeRecipientAccountTx(tx: Pick<Transaction, "messageBytes">, intent: RecipientAccountIntent): Promise<void> {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`, "unsupported");
  const keys = msg.staticAccounts.map(String);
  if (keys[0] !== intent.wallet) throw new SwapGuardError("The wallet is not the fee payer");
  if (msg.header.numSignerAccounts !== 1) throw new SwapGuardError("The transaction needs signatures other than the wallet's");
  const [ata] = await findAssociatedTokenPda({ owner: address(intent.recipient), mint: address(intent.mint), tokenProgram: address(intent.tokenProgram) });
  if (ata !== intent.ata) throw new SwapGuardError("The account to create is not the recipient's canonical token account");

  let limit = DEFAULT_COMPUTE_UNITS;
  let microLamports = 0n;
  let creates = 0;
  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = ins.data ?? new Uint8Array();
    const acc = (ins.accountIndices ?? []).map((i) => (i < keys.length ? keys[i]! : null));
    if (program === PROGRAMS.computeBudget && data[0] === CB_SET_LIMIT) limit = BigInt(readU32(data, 1));
    else if (program === PROGRAMS.computeBudget && data[0] === CB_SET_PRICE) microLamports = readU64(data, 1);
    else if (program === PROGRAMS.ata && data.length === 1 && data[0] === ATA_CREATE_IDEMPOTENT) {
      const expected = [intent.wallet, intent.ata, intent.recipient, intent.mint, PROGRAMS.system, intent.tokenProgram];
      if (acc.length !== expected.length || expected.some((key, i) => acc[i] !== key))
        throw new SwapGuardError("The token account instruction names other accounts than intended");
      creates++;
    } else {
      throw new SwapGuardError(`Unexpected instruction in the token account transaction (program ${program ?? "?"})`);
    }
  }
  if (creates !== 1) throw new SwapGuardError("The transaction must create exactly one token account");
  if ((microLamports * limit) / 1_000_000n > BigInt(intent.maxPriorityLamports)) throw new SwapGuardError("Priority fee above the allowed maximum");
}

export interface CloseAccountsIntent {
  wallet: string;
  /** Exactly these accounts are closed, each once. */
  accounts: readonly string[];
  /** Highest priority fee (lamports) the transaction may carry. */
  maxPriorityLamports: number;
}

/**
 * The transaction we build to reclaim the rent of empty token accounts: nothing but CloseAccount of the two token programs,
 * each naming one of the approved accounts, with the wallet as destination (the rent comes back to it) and as the only authority,
 * plus the compute-budget instructions that set the limit and the price. Whatever else a transaction carried, it is not signed.
 */
export function assertSafeCloseAccountsTx(tx: Pick<Transaction, "messageBytes">, intent: CloseAccountsIntent): void {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`, "unsupported");
  if ("addressTableLookups" in msg && msg.addressTableLookups && msg.addressTableLookups.length > 0)
    throw new SwapGuardError("The transaction uses address lookup tables");
  const keys = msg.staticAccounts.map(String);
  if (keys[0] !== intent.wallet) throw new SwapGuardError("The wallet is not the fee payer");
  if (msg.header.numSignerAccounts !== 1) throw new SwapGuardError("The transaction needs signatures other than the wallet's");

  let limit = DEFAULT_COMPUTE_UNITS;
  let microLamports = 0n;
  const closed: string[] = [];
  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = ins.data ?? new Uint8Array();
    const acc = (ins.accountIndices ?? []).map((i) => (i < keys.length ? keys[i]! : null));
    if (program === PROGRAMS.computeBudget && data[0] === CB_SET_LIMIT && data.length === 5) limit = BigInt(readU32(data, 1));
    else if (program === PROGRAMS.computeBudget && data[0] === CB_SET_PRICE && data.length === 9) microLamports = readU64(data, 1);
    else if ((program === PROGRAMS.token || program === PROGRAMS.token2022) && data.length === 1 && data[0] === TOKEN_CLOSE_ACCOUNT) {
      // [account, destination, authority]: a multisig authority would add signer accounts, so exactly three.
      if (acc.length !== 3 || acc[1] !== intent.wallet || acc[2] !== intent.wallet)
        throw new SwapGuardError("An account close sends the rent or takes its authority from someone else");
      closed.push(acc[0]!);
    } else {
      throw new SwapGuardError(`Unexpected instruction in the close-accounts transaction (program ${program ?? "?"})`);
    }
  }
  if (closed.length === 0) throw new SwapGuardError("The transaction closes no account");
  if (new Set(closed).size !== closed.length) throw new SwapGuardError("The transaction closes the same account twice");
  const approved = new Set(intent.accounts);
  if (closed.length !== approved.size || closed.some((a) => !approved.has(a)))
    throw new SwapGuardError("The transaction closes other accounts than the approved ones");
  if ((microLamports * limit) / 1_000_000n > BigInt(intent.maxPriorityLamports)) throw new SwapGuardError("Priority fee above the allowed maximum");
}

export interface SweepIntent {
  wallet: string;
  recipient: string;
  items: readonly { mint: string; tokenProgram: string; amount: bigint; decimals: number }[];
  /** Highest priority fee (lamports) the transaction may carry. */
  maxPriorityLamports: number;
}

/**
 * The transaction that forwards several bought tokens to one recipient: for each approved item, in order, the idempotent creation of the
 * recipient's canonical account and a TransferChecked of exactly the approved amount from the wallet's canonical account, plus the
 * compute-budget instructions. The addresses are derived here, not taken from the plan. Whatever else it carried, it is not signed.
 */
export async function assertSafeSweepTx(tx: Pick<Transaction, "messageBytes">, intent: SweepIntent): Promise<void> {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`, "unsupported");
  if ("addressTableLookups" in msg && msg.addressTableLookups && msg.addressTableLookups.length > 0)
    throw new SwapGuardError("The transaction uses address lookup tables");
  const keys = msg.staticAccounts.map(String);
  if (keys[0] !== intent.wallet) throw new SwapGuardError("The wallet is not the fee payer");
  if (msg.header.numSignerAccounts !== 1) throw new SwapGuardError("The transaction needs signatures other than the wallet's");
  if (new Set(intent.items.map((i) => i.mint)).size !== intent.items.length) throw new SwapGuardError("The plan sends a token twice");

  let limit = DEFAULT_COMPUTE_UNITS;
  let microLamports = 0n;
  const rest: { program: string | undefined; data: ArrayLike<number>; accounts: (string | null)[] }[] = [];
  for (const ins of msg.instructions) {
    const program = keys[ins.programAddressIndex];
    const data = ins.data ?? new Uint8Array();
    if (program === PROGRAMS.computeBudget && data[0] === CB_SET_LIMIT && data.length === 5) limit = BigInt(readU32(data, 1));
    else if (program === PROGRAMS.computeBudget && data[0] === CB_SET_PRICE && data.length === 9) microLamports = readU64(data, 1);
    else rest.push({ program, data, accounts: (ins.accountIndices ?? []).map((i) => keys[i] ?? null) });
  }
  if (intent.items.length === 0 || rest.length !== intent.items.length * 2)
    throw new SwapGuardError("The transaction holds other instructions than the planned transfers");
  const same = (a: (string | null)[], b: string[]) => a.length === b.length && b.every((key, i) => a[i] === key);
  for (const [n, item] of intent.items.entries()) {
    if (item.tokenProgram !== PROGRAMS.token && item.tokenProgram !== PROGRAMS.token2022) throw new SwapGuardError("Not a token program");
    const ataOf = async (owner: string) =>
      String((await findAssociatedTokenPda({ owner: address(owner), mint: address(item.mint), tokenProgram: address(item.tokenProgram) }))[0]);
    const [source, destination] = await Promise.all([ataOf(intent.wallet), ataOf(intent.recipient)]);
    const [create, transfer] = [rest[n * 2]!, rest[n * 2 + 1]!]; // the count was checked above
    if (create.program !== PROGRAMS.ata || create.data.length !== 1 || create.data[0] !== ATA_CREATE_IDEMPOTENT)
      throw new SwapGuardError("Unexpected instruction where the recipient's account is opened");
    if (!same(create.accounts, [intent.wallet, destination, intent.recipient, item.mint, PROGRAMS.system, item.tokenProgram]))
      throw new SwapGuardError("The token account instruction names other accounts than intended");
    if (transfer.program !== item.tokenProgram || transfer.data.length !== 10 || transfer.data[0] !== TOKEN_TRANSFER_CHECKED)
      throw new SwapGuardError("Unexpected instruction where a token is transferred");
    if (!same(transfer.accounts, [source, item.mint, destination, intent.wallet])) throw new SwapGuardError("A transfer names other accounts than intended");
    if (readU64(transfer.data, 1) !== item.amount || transfer.data[9] !== item.decimals)
      throw new SwapGuardError("A transfer moves another amount than planned");
  }
  if ((microLamports * limit) / 1_000_000n > BigInt(intent.maxPriorityLamports)) throw new SwapGuardError("Priority fee above the allowed maximum");
}

/** Base fee plus priority fee the message pays (lamports), from its own signature count and compute-budget instructions. */
export function messageFeeLamports(tx: Pick<Transaction, "messageBytes">): bigint {
  const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (!("instructions" in msg)) throw new SwapGuardError(`Unsupported transaction message version ${String(msg.version)}`, "unsupported");
  const keys = msg.staticAccounts.map(String);
  let limit = DEFAULT_COMPUTE_UNITS;
  let microLamports = 0n;
  for (const ins of msg.instructions) {
    if (keys[ins.programAddressIndex] !== PROGRAMS.computeBudget) continue;
    const data = ins.data ?? new Uint8Array();
    if (data[0] === CB_SET_LIMIT) limit = BigInt(readU32(data, 1));
    else if (data[0] === CB_SET_PRICE) microLamports = readU64(data, 1);
  }
  return BASE_FEE_LAMPORTS * BigInt(msg.header.numSignerAccounts) + (microLamports * limit + 999_999n) / 1_000_000n;
}

function readU32(data: ArrayLike<number>, offset: number): number {
  if (data.length < offset + 4) return -1;
  return data[offset]! | (data[offset + 1]! << 8) | (data[offset + 2]! << 16) | (data[offset + 3]! * 0x1000000);
}

function readU64(data: ArrayLike<number>, offset: number): bigint {
  if (data.length < offset + 8) return 0n;
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(data[offset + i]!);
  return v;
}
