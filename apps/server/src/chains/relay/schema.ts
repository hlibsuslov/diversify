import type { Hex } from "viem";
import { z } from "zod";

/**
 * The parts of Relay's answers this adapter reads, and nothing else: zod drops every other key. Everything in them is untrusted
 * (checks.ts decides what may be believed). Shapes are Relay's `POST /quote/v2`, `POST /quote/v3` and `GET /intents/status/v3`
 * (docs.relay.link/references/api/get-quote-v2, .../get-quote-v3, .../get-intents-status-v3), checked against recorded answers of
 * 2026-12-18 (test/fixtures/relay/). `RelayQuote` is the shape the checks, the order hash and the bridge adapter read; a /quote/v3
 * answer is parsed on its own strict schema and turned into it (RelayQuoteV3Schema), so nothing downstream knows which endpoint spoke.
 */

const hex = z.custom<Hex>((v) => typeof v === "string" && /^0x[0-9a-fA-F]*$/.test(v), "expected 0x-prefixed hex");
const bareHex = z.string().regex(/^(?:[0-9a-fA-F]{2})*$/);
const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
/** A non-negative integer in base units, as Relay writes amounts: a decimal string. */
const units = z.string().regex(/^[0-9]{1,78}$/);
const seconds = z.number().int().nonnegative();

const EvmTx = z.object({ from: z.string(), to: z.string(), data: hex, value: units, chainId: z.number().int() });

const SolanaInstruction = z.object({
  keys: z.array(z.object({ pubkey: z.string(), isSigner: z.boolean(), isWritable: z.boolean() })).max(64),
  programId: z.string(),
  /** Hex without a 0x prefix. */
  data: bareHex,
});
const SolanaTx = z.object({ instructions: z.array(SolanaInstruction).max(16) });

const Step = z.object({
  id: z.string(),
  kind: z.string(),
  items: z.array(z.object({ data: z.union([EvmTx, SolanaTx]) })).max(4),
});

const QuotedAmount = z.object({
  currency: z.object({ chainId: z.number().int(), address: z.string() }),
  amount: units,
  minimumAmount: units.optional(),
});

/** An order payment's address and currency are text in the chain's own format (hex for EVM, base58 for Solana). */
const OrderRefund = z.object({
  chainId: z.string(),
  recipient: z.string(),
  currency: z.string(),
  minimumAmount: units,
  deadline: seconds,
  extraData: hex,
});

const OrderData = z.object({
  version: z.string(),
  solverChainId: z.string(),
  solver: z.string(),
  salt: z.union([hex, units]),
  inputs: z
    .array(
      z.object({
        payment: z.object({ chainId: z.string(), currency: z.string(), amount: units, weight: units }),
        refunds: z.array(OrderRefund).max(8),
      }),
    )
    .max(4),
  output: z.object({
    chainId: z.string(),
    payments: z.array(z.object({ recipient: z.string(), currency: z.string(), minimumAmount: units, expectedAmount: units })).max(4),
    calls: z.array(hex).max(8),
    deadline: seconds,
    extraData: hex,
  }),
  /** Fees to third parties: we ask for none, so any entry is refused; the shape is not needed. */
  fees: z.array(z.unknown()).max(8),
});
export type RelayOrderData = z.infer<typeof OrderData>;

const QuoteDetails = z.object({
  sender: z.string(),
  recipient: z.string(),
  currencyIn: QuotedAmount,
  currencyOut: QuotedAmount,
});

const PaymentDetails = z.object({ chainId: z.string(), depository: z.string(), currency: z.string(), amount: units });

export const RelayQuoteSchema = z.object({
  requestId: bytes32,
  steps: z.array(Step).min(1).max(8),
  fees: z.object({ gas: z.object({ amountUsd: z.string().optional() }).optional() }).optional(),
  details: QuoteDetails,
  protocol: z.object({ v2: z.object({ orderId: bytes32, orderData: OrderData, paymentDetails: PaymentDetails }) }).optional(),
});
export type RelayQuote = z.infer<typeof RelayQuoteSchema>;
export type RelayStep = RelayQuote["steps"][number];
export type RelayEvmTx = z.infer<typeof EvmTx>;
export type RelaySolanaTx = z.infer<typeof SolanaTx>;
export type RelaySolanaInstruction = z.infer<typeof SolanaInstruction>;

// ---- POST /quote/v3 --------------------------------------------------------------------------------------------------------
// docs.relay.link/references/api/api_guides/migrating-to-quote-v3 (read 2026-12-18; no recorded v3 answer: the test fixtures are derived
// from the recorded v2 ones by the guide's mapping, see test/fixtures/relay-v3/README.md).
//
// What changed from v2, and what this parser does with it: steps are flat (`status`, `data`, `check` on the step, no `items`, no
// per-step `requestId`); step ids are `approve` and `deposit` for what this adapter signs, and any other id (`authorize`, `swap`,
// `send`), signature kind, repeated step or extra key is refused; `fees` holds Relay's own costs, which are already inside the output
// the quote shows, so only an app fee or a sponsorship, which we never ask for, would be a fee we do not model and is refused; the
// origin gas moved to `originGas` and may be null (unknown); `depositAddress` is for deposit-address flows, which are refused.

const FeeComponent = z.object({
  usd: z.string().nullable().optional(),
  amount: z.string().nullable().optional(),
  amountFormatted: z.string().nullable().optional(),
});
/** A component we did not ask for (an app fee, a sponsorship): present as "0", or the quote is refused. */
const NoFee = z.object({ amount: z.string().regex(/^0+$/, "a fee or sponsorship we did not ask for") });

const V3Fees = z.strictObject({
  execution: FeeComponent,
  swap: FeeComponent,
  platform: FeeComponent,
  app: NoFee,
  sponsored: NoFee,
  currency: z.object({ chainId: z.number().int().optional(), decimals: z.number().int().optional(), symbol: z.string().optional() }),
});

const V3Step = z.strictObject({
  id: z.enum(["approve", "deposit"], { error: "only an approve and a deposit step are accepted" }),
  action: z.string().optional(),
  description: z.string().optional(),
  kind: z.literal("transaction", { error: "only transaction steps are accepted (no signature steps)" }),
  status: z.enum(["incomplete", "complete"]),
  data: z.union([EvmTx, SolanaTx]),
  /** Where Relay says to poll: never followed (status is read by request id), only checked to be what it looks like. */
  check: z.strictObject({ endpoint: z.string(), method: z.literal("GET") }).optional(),
  /** Not asked for: absent, null, or the empty string v2 printed on Solana steps. An address is a deposit-address flow, which is refused. */
  depositAddress: z.union([z.null(), z.literal("")]).optional(),
});

export const RelayQuoteV3Schema = z
  .object({
    requestId: bytes32,
    steps: z.array(V3Step).min(1).max(8),
    fees: V3Fees,
    originGas: z.object({ amountUsd: z.string().nullable().optional() }).optional(),
    details: QuoteDetails,
    protocol: z
      .object({
        v2: z.object({
          orderId: bytes32,
          /** Always "onchain" today; another hub is another protocol. Not carried over. */
          hubType: z.literal("onchain").optional(),
          orderData: OrderData,
          /** The solver's signature over the order id (with includeProtocolData): our own hash of the order is what binds, so it is not read. */
          orderSignature: z.string().optional(),
          paymentDetails: PaymentDetails,
        }),
      })
      .optional(),
    /** Present only for options we do not send (fixedRate); a quote that comes with one is not what was asked for. */
    warnings: z.array(z.unknown()).max(0).optional(),
    feeSponsorship: z.null().optional(),
  })
  .superRefine((quote, ctx) => {
    const ids = quote.steps.map((step) => step.id).join(",");
    if (ids !== "deposit" && ids !== "approve,deposit")
      ctx.addIssue({ code: "custom", path: ["steps"], message: `unexpected steps (${ids.slice(0, 60)}): only an approval then a deposit are allowed` });
    if (quote.steps.some((step) => step.id === "deposit" && step.status !== "incomplete"))
      ctx.addIssue({ code: "custom", path: ["steps"], message: "the deposit step is not open" });
  })
  .transform(
    (quote): RelayQuote => ({
      requestId: quote.requestId,
      steps: quote.steps.map((step) => ({ id: step.id, kind: step.kind, items: [{ data: step.data }] })),
      ...(quote.originGas?.amountUsd ? { fees: { gas: { amountUsd: quote.originGas.amountUsd } } } : {}),
      details: quote.details,
      ...(quote.protocol
        ? { protocol: { v2: { orderId: quote.protocol.v2.orderId, orderData: quote.protocol.v2.orderData, paymentDetails: quote.protocol.v2.paymentDetails } } }
        : {}),
    }),
  );

/** Third-party text kept short and printable before it is logged or stored. */
export function cleanText(text: string, max = 200): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}

export const RELAY_STATUSES = ["waiting", "depositing", "pending", "submitted", "success", "failure", "refund"] as const;
export type RelayRequestStatus = (typeof RELAY_STATUSES)[number] | "unknown";

/** Relay writes "N/A" where nothing failed. */
const reasonText = z
  .string()
  .nullish()
  .transform((s) => (s && s !== "N/A" ? cleanText(s, 80) : null));

/** `GET /intents/status/v3`. A status word we don't know reads as "unknown", which is never final. */
export const RelayStatusSchema = z.object({
  status: z.string().transform((s): RelayRequestStatus => ((RELAY_STATUSES as readonly string[]).includes(s) ? (s as RelayRequestStatus) : "unknown")),
  inTxHashes: z.array(z.string().max(128)).max(8).optional(),
  txHashes: z.array(z.string().max(128)).max(8).optional(),
  failReason: reasonText,
  refundFailReason: reasonText,
});
export type RelayStatusAnswer = z.infer<typeof RelayStatusSchema>;
