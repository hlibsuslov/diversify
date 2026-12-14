import { TransactionReceiptNotFoundError, decodeAbiParameters, getAddress, toEventSelector } from "viem";
import type { Hex } from "viem";
import { erc20Abi, messageTransmitterAbi } from "../cctp/abis.ts";
import type { BurnReceipt, CctpEvmReader } from "../types.ts";
import type { EvmClient } from "./client.ts";

const MESSAGE_SENT = toEventSelector("event MessageSent(bytes message)");
const lower = (a: string): Hex => a.toLowerCase() as Hex;

/** Reads of the CCTP V2 contracts through the driver's own RPC client (fallback endpoints, same rate handling as everything else). */
export class EvmCctp implements CctpEvmReader {
  private client: EvmClient;
  constructor(client: EvmClient) {
    this.client = client;
  }

  async allowance(token: string, owner: string, spender: string): Promise<bigint> {
    return this.client.readContract({ address: getAddress(token), abi: erc20Abi, functionName: "allowance", args: [getAddress(owner), getAddress(spender)] });
  }

  async usedNonce(messageTransmitter: string, nonce: string): Promise<boolean> {
    const used = await this.client.readContract({
      address: getAddress(messageTransmitter),
      abi: messageTransmitterAbi,
      functionName: "usedNonces",
      args: [nonce as Hex],
    });
    return used > 0n;
  }

  async burnReceipt(txHash: string, messageTransmitter: string): Promise<BurnReceipt> {
    let receipt: Awaited<ReturnType<EvmClient["getTransactionReceipt"]>>;
    try {
      receipt = await this.client.getTransactionReceipt({ hash: txHash as Hex });
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError) return { state: "pending" };
      throw err;
    }
    if (receipt.status !== "success") return { state: "failed" };
    const messages: string[] = [];
    for (const log of receipt.logs) {
      if (lower(log.address) !== lower(messageTransmitter) || log.topics[0] !== MESSAGE_SENT) continue;
      const [message] = decodeAbiParameters([{ type: "bytes" }], log.data);
      messages.push(message);
    }
    return { state: "confirmed", messages, blockNumber: receipt.blockNumber };
  }
}
