import { getAddressDecoder, getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Transaction } from "@solana/kit";
import { z } from "zod";
import { DirectUnsupportedError } from "../types.ts";
import { WSOL_MINT, tokenBalanceDeltas, type BalanceMeta } from "./balances.ts";
import { PROGRAMS, type DirectSwapIntent } from "./swap-guard.ts";

/**
 * Direct delivery on Solana: the swap pays the recipient's token account itself. Jupiter's /swap assumes that account
 * is already initialized, so before asking for a swap we look at it ourselves (through our own RPC, never through the
 * aggregator) and either prove it can take the output, or create it with a transaction we build.
 */

const TOKEN_ACCOUNT_BASE_SIZE = 165;
/** Token-2022 accounts append an account-type byte and TLV extensions. The associated-token program always adds ImmutableOwner (a 4-byte header, no value). */
const TOKEN_2022_ACCOUNT_TYPE_BYTE = 1;
const TLV_HEADER = 4;
const STATE_INITIALIZED = 1;

/**
 * Mint extensions that cannot change what a recipient ends up holding. Everything else (transfer fee, transfer hook,
 * non-transferable, confidential transfer, permanent delegate, pausable, interest-bearing or scaled display amounts,
 * and anything new) means we cannot prove the recipient receives what the swap pays out.
 */
const HARMLESS_MINT_EXTENSIONS: ReadonlySet<string> = new Set([
  "metadataPointer",
  "tokenMetadata",
  "groupPointer",
  "groupMemberPointer",
  "tokenGroup",
  "tokenGroupMember",
  "mintCloseAuthority",
]);
/** Account-side extensions: ImmutableOwner is what every Token-2022 associated account carries. */
const HARMLESS_ACCOUNT_EXTENSIONS: ReadonlySet<string> = new Set(["immutableOwner"]);

export interface MintFacts {
  programId: string;
  extensions: ReadonlyMap<string, unknown>;
}

/** Throws DirectUnsupportedError unless the mint is a plain SPL mint or a Token-2022 mint with only harmless extensions. */
export function assertDeliverableMint(mint: MintFacts): void {
  if (mint.programId !== PROGRAMS.token && mint.programId !== PROGRAMS.token2022) throw new DirectUnsupportedError("the output is not an SPL token");
  for (const [extension, state] of mint.extensions) {
    if (HARMLESS_MINT_EXTENSIONS.has(extension)) continue;
    if (extension === "defaultAccountState") {
      const accountState = z.looseObject({ accountState: z.string() }).safeParse(state);
      if (accountState.success && accountState.data.accountState === "initialized") continue;
      throw new DirectUnsupportedError("new token accounts of this mint start frozen (Token-2022 default account state)");
    }
    throw new DirectUnsupportedError(REASONS[extension] ?? `unknown Token-2022 mint extension "${extension}"`);
  }
}

const REASONS: Record<string, string> = {
  transferFeeConfig: "the mint charges a Token-2022 transfer fee, so the recipient would receive less than the swap pays out",
  transferHook: "the mint has a Token-2022 transfer hook, which needs extra accounts and can block the transfer",
  nonTransferable: "the mint is non-transferable (Token-2022)",
  confidentialTransferMint: "the mint enables confidential transfers (Token-2022)",
  confidentialTransferFeeConfig: "the mint enables confidential transfer fees (Token-2022)",
  permanentDelegate: "the mint has a permanent delegate that can move or burn any holder's tokens (Token-2022)",
  pausableConfig: "the mint can be paused (Token-2022)",
  interestBearingConfig: "the mint shows interest-bearing amounts (Token-2022)",
  scaledUiAmountConfig: "the mint scales displayed amounts (Token-2022)",
};

/** Data size of the recipient's associated token account for a mint that passed assertDeliverableMint; its rent is read from the RPC for this size. */
export function recipientAccountSize(tokenProgram: string): number {
  return tokenProgram === PROGRAMS.token2022 ? TOKEN_ACCOUNT_BASE_SIZE + TOKEN_2022_ACCOUNT_TYPE_BYTE + TLV_HEADER : TOKEN_ACCOUNT_BASE_SIZE;
}

const ParsedTokenAccount = z.object({
  parsed: z.object({
    type: z.literal("account"),
    info: z.looseObject({
      mint: z.string(),
      owner: z.string(),
      state: z.string(),
      extensions: z.array(z.looseObject({ extension: z.string() })).optional(),
    }),
  }),
});

/** The relevant slice of a getAccountInfo(jsonParsed) value. */
export interface RpcAccountValue {
  owner: string;
  data: unknown;
  space?: bigint | number;
}

export type RecipientAccountState = "ready" | "missing";

/**
 * Is the account at the recipient's canonical address something the swap can pay into? `missing` means nothing is
 * there yet (or only lamports sent to the address), so our idempotent creation will make it. Anything that exists
 * and is not exactly the right token account throws DirectUnsupportedError.
 */
export function classifyRecipientAccount(
  value: RpcAccountValue | null,
  expected: { tokenProgram: string; mint: string; owner: string },
): RecipientAccountState {
  if (value === null) return "missing";
  if (value.owner === PROGRAMS.system && isEmpty(value)) return "missing";
  if (value.owner !== expected.tokenProgram) {
    throw new DirectUnsupportedError(`the recipient's token account address is held by program ${value.owner}, not the mint's token program`);
  }
  const parsed = ParsedTokenAccount.safeParse(value.data);
  if (!parsed.success) throw new DirectUnsupportedError("the recipient's token account could not be read");
  const { info } = parsed.data.parsed;
  if (info.mint !== expected.mint) throw new DirectUnsupportedError("the recipient's token account at the canonical address belongs to a different mint");
  if (info.owner !== expected.owner) throw new DirectUnsupportedError("the recipient's token account at the canonical address is owned by someone else");
  if (info.state !== "initialized") throw new DirectUnsupportedError(`the recipient's token account is ${info.state}`);
  for (const { extension } of info.extensions ?? []) {
    if (!HARMLESS_ACCOUNT_EXTENSIONS.has(extension)) throw new DirectUnsupportedError(`the recipient's token account has the "${extension}" extension`);
  }
  return "ready";
}

function isEmpty(value: RpcAccountValue): boolean {
  if (value.space !== undefined) return Number(value.space) === 0;
  return Array.isArray(value.data) && value.data[0] === "";
}

// ── simulation proof ─────────────────────────────────────────────────────────

export interface AccountSnapshot {
  lamports: bigint;
  owner: string;
  data: Uint8Array;
}

interface TokenAccountBase {
  mint: string;
  owner: string;
  amount: bigint;
  state: number;
}

export function parseTokenAccountBase(data: Uint8Array): TokenAccountBase | null {
  if (data.length < TOKEN_ACCOUNT_BASE_SIZE) return null;
  const decoder = getAddressDecoder();
  let amount = 0n;
  for (let i = 7; i >= 0; i--) amount = (amount << 8n) | BigInt(data[64 + i]!);
  return { mint: decoder.decode(data.subarray(0, 32)), owner: decoder.decode(data.subarray(32, 64)), amount, state: data[108]! };
}

/** Owner, delegate, state, native reserve, delegated amount and close authority: everything of the base layout except the balance. */
function sameAuthorities(a: Uint8Array, b: Uint8Array): boolean {
  const same = (from: number, to: number) => a.subarray(from, to).every((byte, i) => byte === b[from + i]);
  return same(0, 64) && same(72, TOKEN_ACCOUNT_BASE_SIZE);
}

export interface DirectProofInput {
  wallet: string;
  intent: DirectSwapIntent;
  /** Base plus priority fee the message may cost the wallet. */
  fee: bigint;
  /**
   * Accounts before and after the swap: [wallet's input token account, wallet, recipient's token account, wallet's own token
   * account for the output mint]. Jupiter routes the output through that last one and opens it first when it is missing.
   */
  before: readonly (AccountSnapshot | null)[];
  after: readonly (AccountSnapshot | null)[];
  /** The simulation's own token balances (a snapshot consistent with its result). */
  balances: BalanceMeta;
  /** The recipient account's amount as that snapshot saw it before the swap, when it lists the account. */
  recipientBefore: bigint | null;
}

export type DirectProof = { ok: true; amountOut: bigint } | { ok: false; error: string; amountOut: bigint | null };

/**
 * What the simulation of the exact signed bytes must show: the recipient's account gains at least minOut of the right
 * mint, the wallet gives at most the approved input, and nothing else of the wallet's moves beyond the fee.
 */
export function proveDirectDelivery(input: DirectProofInput): DirectProof {
  const { wallet, intent, before, after } = input;
  const [inBefore, walletBefore, outBefore, ownBefore] = before;
  const [inAfter, walletAfter, outAfter, ownAfter] = after;
  const inputIsWsol = intent.inputMint === WSOL_MINT;
  const refuse = (error: string, amountOut: bigint | null = null): DirectProof => ({ ok: false, error, amountOut });

  // Recipient: right program, mint, owner, state; it gained at least minOut.
  if (!outBefore) return refuse("The recipient's token account does not exist");
  const outPre = parseTokenAccountBase(outBefore.data);
  const outPost = outAfter ? parseTokenAccountBase(outAfter.data) : null;
  if (!outPre || !outPost || !outAfter) return refuse("The recipient's token account cannot be read after the swap");
  const snapshots = [
    { when: "before", account: outBefore, base: outPre },
    { when: "after", account: outAfter, base: outPost },
  ];
  for (const { when, account, base } of snapshots) {
    if (account.owner !== intent.outputTokenProgram) return refuse(`The recipient's token account is held by another program ${when} the swap`);
    if (base.mint !== intent.outputMint || base.owner !== intent.recipient || base.state !== STATE_INITIALIZED) {
      return refuse(`The recipient's token account is not an initialized account of the right mint and owner ${when} the swap`);
    }
  }
  // A deposit that lands between our read and the simulation must not be counted as swap output: the higher starting balance wins.
  const startAmount = input.recipientBefore !== null && input.recipientBefore > outPre.amount ? input.recipientBefore : outPre.amount;
  const received = outPost.amount - startAmount;
  if (received < intent.minOut)
    return refuse(`The recipient would receive ${received}, below the approved minimum ${intent.minOut}`, received > 0n ? received : 0n);

  // Wallet: its system account is still a plain account, and its input account keeps its authorities.
  if (!walletBefore || !walletAfter) return refuse("The wallet's account cannot be read");
  if (walletAfter.owner !== PROGRAMS.system || walletAfter.data.length !== 0) return refuse("The swap changes the wallet's account itself");
  if (!inputIsWsol && (!inBefore || !inAfter)) return refuse("The wallet's input token account is missing or closed by the swap");
  if (inBefore && inAfter) {
    const preIn = parseTokenAccountBase(inBefore.data);
    const postIn = parseTokenAccountBase(inAfter.data);
    if (!preIn || !postIn) return refuse("The wallet's input token account cannot be read");
    if (preIn.owner !== wallet || preIn.mint !== intent.inputMint) return refuse("The wallet's input token account is not its own account of the input mint");
    if (inAfter.owner !== inBefore.owner || !sameAuthorities(inBefore.data, inAfter.data))
      return refuse("The swap changes the owner or authorities of the wallet's input token account");
    if (preIn.amount - postIn.amount > intent.amountIn)
      return refuse(`The swap takes ${preIn.amount - postIn.amount} from the wallet, above the approved ${intent.amountIn}`, received);
  }

  // The wallet's own account for the output mint stays the wallet's: its owner is the wallet, it never loses tokens, and the
  // rent of opening it is a deposit on an account the wallet owns, not a fee.
  if (ownAfter) {
    const own = parseTokenAccountBase(ownAfter.data);
    if (!own || ownAfter.owner !== intent.outputTokenProgram || own.owner !== wallet || own.mint !== intent.outputMint)
      return refuse("The wallet's own account for the output mint is not what it should be after the swap");
    if (ownBefore && !sameAuthorities(ownBefore.data, ownAfter.data))
      return refuse("The swap changes the authorities of the wallet's own account for the output mint");
    const ownPre = ownBefore ? parseTokenAccountBase(ownBefore.data) : null;
    if (ownPre && own.amount < ownPre.amount) return refuse("The swap takes tokens out of the wallet's own account for the output mint");
  }

  // Lamports across the wallet and its own token accounts (wrapped SOL, the output account) may only fall by the fee, plus the wrapped input for a SOL swap.
  const heldBefore = walletBefore.lamports + (inputIsWsol ? (inBefore?.lamports ?? 0n) : 0n) + (ownBefore?.lamports ?? 0n);
  const heldAfter = walletAfter.lamports + (inputIsWsol ? (inAfter?.lamports ?? 0n) : 0n) + (ownAfter?.lamports ?? 0n);
  const allowedDrop = input.fee + (inputIsWsol ? intent.amountIn : 0n);
  if (heldBefore - heldAfter > allowedDrop)
    return refuse(`The wallet's SOL would fall by ${heldBefore - heldAfter}, above the fee and input allowed (${allowedDrop})`, received);

  // Every other token account of the wallet is untouched; the input mint's accounts together give at most the input, and the
  // output mint's accounts may keep dust from routing but never lose tokens.
  let inputMintDelta = 0n;
  for (const row of tokenBalanceDeltas(input.balances, wallet)) {
    if (row.mint === intent.inputMint) inputMintDelta += row.delta;
    else if (row.mint === intent.outputMint) {
      if (row.delta < 0n) return refuse(`The swap takes ${-row.delta} of ${row.mint} the wallet already held`, received);
    } else if (row.delta !== 0n) return refuse(`The swap changes the wallet's balance of ${row.mint}`, received);
  }
  if (!inputIsWsol && -inputMintDelta > intent.amountIn)
    return refuse(`The wallet's ${intent.inputMint} balance falls by ${-inputMintDelta}, above the approved ${intent.amountIn}`, received);

  return { ok: true, amountOut: received };
}

// ── what actually landed ─────────────────────────────────────────────────────

/** The shape of a signed transaction, read from its own message (it is what was validated and signed). */
export interface SignedShape {
  /** swap: carries a Jupiter route. prep: only creates token accounts. close: only token-program instructions (closing accounts). other: a transfer or anything else. */
  kind: "swap" | "prep" | "close" | "other";
  keys: string[];
  instructions: { program: string; accounts: number[] }[];
}

/** Null when the bytes are not a Solana transaction (the caller then falls back to the plain balance measurement). */
export function inspectSignedTransaction(raw: string): SignedShape | null {
  try {
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(raw));
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (!("instructions" in msg)) return null;
    const keys = msg.staticAccounts.map(String);
    const instructions = msg.instructions.map((ins) => ({ program: keys[ins.programAddressIndex] ?? "", accounts: [...(ins.accountIndices ?? [])] }));
    const programs = new Set(instructions.map((i) => i.program));
    const kind = programs.has(PROGRAMS.jupiter)
      ? "swap"
      : programs.has(PROGRAMS.ata) && [...programs].every((p) => p === PROGRAMS.ata || p === PROGRAMS.computeBudget)
        ? "prep"
        : (programs.has(PROGRAMS.token) || programs.has(PROGRAMS.token2022)) &&
            [...programs].every((p) => p === PROGRAMS.token || p === PROGRAMS.token2022 || p === PROGRAMS.computeBudget)
          ? "close"
          : "other";
    return { kind, keys, instructions };
  } catch {
    return null;
  }
}

/** Static account keys of a message, for looking an account up by index rather than assuming where it sits. */
export function staticAccountKeys(messageBytes: Pick<Transaction, "messageBytes">["messageBytes"]): string[] {
  const msg = getCompiledTransactionMessageDecoder().decode(messageBytes);
  return msg.staticAccounts.map(String);
}

/**
 * How much of `asset` the recipient's token account gained in one confirmed swap, or null when that cannot be proven:
 * the transaction's token balances are missing, the owner's accounts of the mint are not exactly one, or anything but the
 * Jupiter instruction names that account (then the balance change could include something else). Never negative.
 * The fee is not part of a token amount, and the wallet that paid it is not the owner measured here.
 */
export function measureRecipientDelivery(
  meta: BalanceMeta,
  accountKeys: readonly { pubkey: string }[],
  shape: SignedShape,
  watch: { owner: string; asset: string },
): bigint | null {
  if (!meta.preTokenBalances || !meta.postTokenBalances) return null;
  const rows = tokenBalanceDeltas(meta, watch.owner).filter((r) => r.mint === watch.asset);
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const account = accountKeys[row.accountIndex]?.pubkey;
  const staticIndex = account === undefined ? -1 : shape.keys.indexOf(account);
  if (staticIndex < 0) return null;
  const naming = shape.instructions.filter((i) => i.accounts.includes(staticIndex));
  if (naming.length !== 1 || naming[0]!.program !== PROGRAMS.jupiter) return null;
  return row.delta > 0n ? row.delta : null;
}
