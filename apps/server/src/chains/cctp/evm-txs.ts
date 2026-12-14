import { encodeFunctionData, getAddress } from "viem";
import type { Hex } from "viem";
import type { PreparedTx } from "../types.ts";
import { erc20Abi, messageTransmitterAbi, tokenMessengerAbi } from "./abis.ts";
import { addressToBytes32 } from "./message.ts";

/**
 * The transactions of a CCTP leg on an EVM chain, as the EVM driver signs them (PreparedTx payload: to, data, value).
 * The approval is for exactly the amount burned, never unlimited.
 */

const tx = (label: string, to: string, data: Hex, dependsOnPrevious = false): PreparedTx => {
  const payload = { to: to.toLowerCase(), data, value: "0" };
  return dependsOnPrevious ? { label, payload, dependsOnPrevious } : { label, payload };
};

export function approveBurnTx(usdc: string, tokenMessenger: string, amount: bigint): PreparedTx {
  if (amount <= 0n) throw new Error("Approval amount must be positive");
  return tx("approve", usdc, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [getAddress(tokenMessenger), amount] }));
}

export interface BurnParams {
  tokenMessenger: string;
  usdc: string;
  amount: bigint;
  destinationDomain: number;
  /** Who is minted the USDC, as the destination chain's address. */
  mintRecipient: string;
  /** Zero: anyone may relay the message. */
  destinationCaller?: Hex;
  maxFee: bigint;
  minFinalityThreshold: number;
}

export function depositForBurnTx(p: BurnParams, dependsOnPrevious: boolean): PreparedTx {
  if (p.amount <= 0n) throw new Error("Burn amount must be positive");
  if (p.maxFee >= p.amount) throw new Error("The fee ceiling must be below the amount");
  const data = encodeFunctionData({
    abi: tokenMessengerAbi,
    functionName: "depositForBurn",
    args: [
      p.amount,
      p.destinationDomain,
      addressToBytes32(p.mintRecipient),
      getAddress(p.usdc),
      p.destinationCaller ?? (`0x${"00".repeat(32)}` as Hex),
      p.maxFee,
      p.minFinalityThreshold,
    ],
  });
  return tx("burn", p.tokenMessenger, data, dependsOnPrevious);
}

export function receiveMessageTx(messageTransmitter: string, message: string, attestation: string): PreparedTx {
  const data = encodeFunctionData({ abi: messageTransmitterAbi, functionName: "receiveMessage", args: [message as Hex, attestation as Hex] });
  return tx("receive", messageTransmitter, data);
}
