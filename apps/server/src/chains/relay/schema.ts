import type { Hex } from "viem";
import { z } from "zod";

/**
 * The parts of Relay's answers this adapter reads, and nothing else: zod drops every other key. Everything in them is untrusted
 * (checks.ts decides what may be believed). Shapes are Relay's `POST /quote/v2` and `GET /intents/status/v3`
 * (docs.relay.link/references/api/get-quote-v2, .../get-intents-status-v3), checked against recorded answers of 2026-12-18
 * (test/fixtures/relay/).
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

export const RelayQuoteSchema = z.object({
  requestId: bytes32,
  steps: z.array(Step).min(1).max(8),
  fees: z.object({ gas: z.object({ amountUsd: z.string().optional() }).optional() }).optional(),
  details: z.object({
    sender: z.string(),
    recipient: z.string(),
    currencyIn: QuotedAmount,
    currencyOut: QuotedAmount,
  }),
  protocol: z
    .object({
      v2: z.object({
        orderId: bytes32,
        orderData: OrderData,
        paymentDetails: z.object({ chainId: z.string(), depository: z.string(), currency: z.string(), amount: units }),
      }),
    })
    .optional(),
});
export type RelayQuote = z.infer<typeof RelayQuoteSchema>;
export type RelayStep = RelayQuote["steps"][number];
export type RelayEvmTx = z.infer<typeof EvmTx>;
export type RelaySolanaTx = z.infer<typeof SolanaTx>;
export type RelaySolanaInstruction = z.infer<typeof SolanaInstruction>;

/** Third-party text kept short and printable before it is logged or stored. */
export function cleanText(text: string, max = 200): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
}

export const RELAY_STATUSES = ["waiting", "depositing", "pending", "submitted", "success", "failure", "refund"] as const;
export type RelayRequestStatus = (typeof RELAY_STATUSES)[number] | "unknown";

const reasonText = z
  .string()
  .nullish()
  .transform((s) => (s ? cleanText(s, 80) : null));

/** `GET /intents/status/v3`. A status word we don't know reads as "unknown", which is never final. */
export const RelayStatusSchema = z.object({
  status: z.string().transform((s): RelayRequestStatus => ((RELAY_STATUSES as readonly string[]).includes(s) ? (s as RelayRequestStatus) : "unknown")),
  inTxHashes: z.array(z.string().max(128)).max(8).optional(),
  txHashes: z.array(z.string().max(128)).max(8).optional(),
  failReason: reasonText,
  refundFailReason: reasonText,
});
export type RelayStatusAnswer = z.infer<typeof RelayStatusSchema>;
