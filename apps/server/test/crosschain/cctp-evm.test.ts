import { decodeFunctionData, encodeAbiParameters, getAddress, toEventSelector, type Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { erc20Abi, messageTransmitterAbi, tokenMessengerAbi } from "../../src/chains/cctp/abis.ts";
import { CCTP_CHAINS } from "../../src/chains/cctp/config.ts";
import { approveBurnTx, depositForBurnTx, receiveMessageTx } from "../../src/chains/cctp/evm-txs.ts";
import { addressToBytes32 } from "../../src/chains/cctp/message.ts";
import { EvmDriver } from "../../src/chains/evm/index.ts";
import { parseTxPayload } from "../../src/chains/evm/swap.ts";
import { fakeChain } from "../evm/fake-chain.ts";
import { HASH_A, rpcReceipt, startFakeRpc, type FakeRpc } from "../evm/fake-rpc.ts";

const ETH = CCTP_CHAINS.ethereum!;
if (ETH.kind !== "evm") throw new Error("ethereum is an EVM chain");
const WALLET = "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf";
const RECIPIENT = "0x2222222222222222222222222222222222222222";

const servers: FakeRpc[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

describe("the transactions of a CCTP leg", () => {
  it("approves exactly the amount, never an unlimited allowance", () => {
    const tx = approveBurnTx(ETH.usdc, ETH.tokenMessenger, 25_000_000n);
    const { to, data, value } = parseTxPayload(tx.payload);
    expect(to).toBe(ETH.usdc);
    expect(value).toBe(0n);
    const call = decodeFunctionData({ abi: erc20Abi, data });
    expect(call.functionName).toBe("approve");
    expect(call.args).toEqual([getAddress(ETH.tokenMessenger), 25_000_000n]);
    expect(() => approveBurnTx(ETH.usdc, ETH.tokenMessenger, 0n)).toThrow();
  });

  it("burns through TokenMessengerV2 with the recipient, domain, ceiling and finality that were planned", () => {
    const tx = depositForBurnTx(
      {
        tokenMessenger: ETH.tokenMessenger,
        usdc: ETH.usdc,
        amount: 25_000_000n,
        destinationDomain: 6,
        mintRecipient: RECIPIENT,
        maxFee: 2_500n,
        minFinalityThreshold: 2000,
      },
      true,
    );
    expect(tx.label).toBe("burn");
    expect(tx.dependsOnPrevious).toBe(true);
    const { to, data } = parseTxPayload(tx.payload);
    expect(to).toBe(ETH.tokenMessenger);
    const call = decodeFunctionData({ abi: tokenMessengerAbi, data });
    expect(call.functionName).toBe("depositForBurn");
    expect(call.args).toEqual([25_000_000n, 6, addressToBytes32(RECIPIENT), getAddress(ETH.usdc), `0x${"00".repeat(32)}`, 2_500n, 2000]);
  });

  it("refuses a fee ceiling that eats the amount", () => {
    expect(() =>
      depositForBurnTx(
        {
          tokenMessenger: ETH.tokenMessenger,
          usdc: ETH.usdc,
          amount: 100n,
          destinationDomain: 6,
          mintRecipient: RECIPIENT,
          maxFee: 100n,
          minFinalityThreshold: 1000,
        },
        false,
      ),
    ).toThrow(/ceiling/);
  });

  it("mints through MessageTransmitterV2 with the attested message", () => {
    const tx = receiveMessageTx(ETH.messageTransmitter, "0xaabb", "0xccdd");
    const { to, data } = parseTxPayload(tx.payload);
    expect(to).toBe(ETH.messageTransmitter);
    expect(decodeFunctionData({ abi: messageTransmitterAbi, data }).args).toEqual(["0xaabb", "0xccdd"]);
  });
});

describe("reading CCTP state from an EVM chain (fake contracts)", () => {
  const driverOn = async (handlers: Record<string, (p: unknown[]) => unknown>) => {
    const rpc = await startFakeRpc(handlers);
    servers.push(rpc);
    return new EvmDriver({ chain: "ethereum", rpcUrls: [rpc.url], confirmations: 3 });
  };

  it("reads an allowance and a used nonce from the contracts", async () => {
    const used = new Set<string>([`0x${"11".repeat(32)}`]);
    const chain = fakeChain({
      [ETH.usdc]: {
        abi: erc20Abi,
        fns: {
          allowance: ([owner, spender]) => (String(owner).toLowerCase() === WALLET && String(spender).toLowerCase() === ETH.tokenMessenger ? 7_000_000n : 0n),
        },
      },
      [ETH.messageTransmitter]: { abi: messageTransmitterAbi, fns: { usedNonces: ([n]) => (used.has(String(n)) ? 1n : 0n) } },
    });
    const driver = await driverOn(chain.handlers);
    expect(await driver.cctp.allowance(ETH.usdc, WALLET, ETH.tokenMessenger)).toBe(7_000_000n);
    expect(await driver.cctp.allowance(ETH.usdc, RECIPIENT, ETH.tokenMessenger)).toBe(0n);
    expect(await driver.cctp.usedNonce(ETH.messageTransmitter, `0x${"11".repeat(32)}`)).toBe(true);
    expect(await driver.cctp.usedNonce(ETH.messageTransmitter, `0x${"22".repeat(32)}`)).toBe(false);
  });

  it("reads the message a burn emitted from its receipt, and only from MessageTransmitterV2", async () => {
    const MESSAGE_SENT = toEventSelector("event MessageSent(bytes message)");
    const message: Hex = `0x${"ab".repeat(376)}`;
    const data = encodeAbiParameters([{ type: "bytes" }], [message]);
    const receipt = rpcReceipt({
      logs: [
        {
          address: ETH.usdc,
          topics: [MESSAGE_SENT],
          data,
          blockNumber: "0x64",
          transactionHash: HASH_A,
          transactionIndex: "0x0",
          blockHash: `0x${"b".repeat(64)}`,
          logIndex: "0x0",
          removed: false,
        },
        {
          address: ETH.messageTransmitter,
          topics: [MESSAGE_SENT],
          data,
          blockNumber: "0x64",
          transactionHash: HASH_A,
          transactionIndex: "0x0",
          blockHash: `0x${"b".repeat(64)}`,
          logIndex: "0x1",
          removed: false,
        },
      ],
    });
    const driver = await driverOn({ eth_getTransactionReceipt: () => receipt });
    const out = await driver.cctp.burnReceipt(HASH_A, ETH.messageTransmitter);
    expect(out).toEqual({ state: "confirmed", messages: [message], blockNumber: 100n });
  });

  it("tells a pending burn and a reverted one apart", async () => {
    const pending = await driverOn({ eth_getTransactionReceipt: () => null });
    expect(await pending.cctp.burnReceipt(HASH_A, ETH.messageTransmitter)).toEqual({ state: "pending" });
    const reverted = await driverOn({ eth_getTransactionReceipt: () => rpcReceipt({ status: "0x0" }) });
    expect(await reverted.cctp.burnReceipt(HASH_A, ETH.messageTransmitter)).toEqual({ state: "failed" });
  });
});
