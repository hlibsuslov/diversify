import { getAddressEncoder, address as solanaAddress } from "@solana/kit";
import { bytesToHex, hashStruct, isAddress, type Hex } from "viem";
import { RELAY_CHAIN_INFO, RELAY_CHAINS, type RelayChain } from "./contracts.ts";
import type { RelayOrderData } from "./schema.ts";

/**
 * The id of a Relay settlement-protocol order, recomputed locally. A deposit carries this id (`depositErc20(..., id)`, the `id` of
 * the Solana `deposit_token`), and the id is a hash of the whole order: who gets paid, how much at least, in which currency and on
 * which chain, who is refunded, which contract fills. So an id that equals the hash of an order we have read commits the deposit to
 * exactly that order. Relay's quote carries its own `orderId`, which proves nothing until it is recomputed here.
 *
 * Port of `getOrderId` / `normalizeOrder` / `ORDER_EIP712_TYPES` of @relay-protocol/settlement-sdk 0.0.165 (MIT,
 * github.com/relayprotocol/settlement-protocol, packages/sdk/src/order), which Relay's input-validation guide tells integrators to use
 * (docs.relay.link/references/api/api_core_concepts/input-validation): an EIP-712 struct hash of the order, accounts and currencies
 * as raw bytes (20 for an EVM address, the 32-byte key for Solana). Only the chains of this adapter are known; an order that names
 * another chain, or carries fees or output calls, is not hashed. Verified against every recorded quote (test/relay/order.test.ts).
 */

const ORDER_TYPES = {
  Order: [
    { name: "version", type: "string" },
    { name: "solverChainId", type: "string" },
    { name: "solver", type: "address" },
    { name: "salt", type: "uint256" },
    { name: "inputs", type: "Input[]" },
    { name: "output", type: "Output" },
    { name: "fees", type: "Fee[]" },
  ],
  Input: [
    { name: "payment", type: "InputPayment" },
    { name: "refunds", type: "InputRefund[]" },
  ],
  InputPayment: [
    { name: "chainId", type: "string" },
    { name: "currency", type: "bytes" },
    { name: "amount", type: "uint256" },
    { name: "weight", type: "uint256" },
  ],
  InputRefund: [
    { name: "chainId", type: "string" },
    { name: "recipient", type: "bytes" },
    { name: "currency", type: "bytes" },
    { name: "minimumAmount", type: "uint256" },
    { name: "deadline", type: "uint32" },
    { name: "extraData", type: "bytes" },
  ],
  Output: [
    { name: "chainId", type: "string" },
    { name: "payments", type: "OutputPayment[]" },
    { name: "deadline", type: "uint32" },
    { name: "calls", type: "bytes[]" },
    { name: "extraData", type: "bytes" },
  ],
  OutputPayment: [
    { name: "recipient", type: "bytes" },
    { name: "currency", type: "bytes" },
    { name: "minimumAmount", type: "uint256" },
    { name: "expectedAmount", type: "uint256" },
  ],
  Fee: [
    { name: "recipientChainId", type: "string" },
    { name: "recipient", type: "bytes" },
    { name: "currencyChainId", type: "string" },
    { name: "currency", type: "bytes" },
    { name: "amount", type: "uint256" },
  ],
} as const;

export class RelayOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RelayOrderError";
  }
}

/** The chain of an order's `chainId` (the protocol's name for it), or null when it is not one of ours. */
export function chainOfProtocolId(protocolChainId: string): RelayChain | null {
  return RELAY_CHAINS.find((c) => RELAY_CHAIN_INFO[c].protocolChainId === protocolChainId) ?? null;
}

const solanaEncoder = getAddressEncoder();

/** An account or currency as the protocol hashes it: the raw bytes of the address of the chain's family. */
function accountBytes(protocolChainId: string, value: string): Hex {
  const chain = chainOfProtocolId(protocolChainId);
  if (!chain) throw new RelayOrderError(`The order names a chain this adapter does not know (${protocolChainId.slice(0, 24)})`);
  if (RELAY_CHAIN_INFO[chain].family === "evm") {
    if (!isAddress(value, { strict: false })) throw new RelayOrderError(`Not an EVM address: ${value.slice(0, 48)}`);
    return value.toLowerCase() as Hex;
  }
  try {
    return bytesToHex(new Uint8Array(solanaEncoder.encode(solanaAddress(value))));
  } catch {
    throw new RelayOrderError(`Not a Solana address: ${value.slice(0, 48)}`);
  }
}

/** The order's id; throws RelayOrderError when the order cannot be hashed (an unknown chain or address, fees, output calls). */
export function relayOrderId(order: RelayOrderData): Hex {
  if (order.fees.length > 0) throw new RelayOrderError("The order pays fees to third parties");
  if (order.output.calls.length > 0) throw new RelayOrderError("The order runs calls on the destination chain");
  if (!isAddress(order.solver, { strict: false })) throw new RelayOrderError("The order's solver is not an EVM address");
  const out = order.output;
  return hashStruct({
    types: ORDER_TYPES,
    primaryType: "Order",
    data: {
      version: order.version,
      solverChainId: order.solverChainId,
      solver: order.solver,
      salt: BigInt(order.salt),
      inputs: order.inputs.map((input) => ({
        payment: {
          chainId: input.payment.chainId,
          currency: accountBytes(input.payment.chainId, input.payment.currency),
          amount: BigInt(input.payment.amount),
          weight: BigInt(input.payment.weight),
        },
        refunds: input.refunds.map((r) => ({
          chainId: r.chainId,
          recipient: accountBytes(r.chainId, r.recipient),
          currency: accountBytes(r.chainId, r.currency),
          minimumAmount: BigInt(r.minimumAmount),
          deadline: r.deadline,
          extraData: r.extraData,
        })),
      })),
      output: {
        chainId: out.chainId,
        payments: out.payments.map((p) => ({
          recipient: accountBytes(out.chainId, p.recipient),
          currency: accountBytes(out.chainId, p.currency),
          minimumAmount: BigInt(p.minimumAmount),
          expectedAmount: BigInt(p.expectedAmount),
        })),
        deadline: out.deadline,
        calls: [],
        extraData: out.extraData,
      },
      fees: [],
    },
  });
}
