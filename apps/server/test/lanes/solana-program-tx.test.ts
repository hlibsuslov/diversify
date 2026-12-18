import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import { RELAY_SOLANA } from "../../src/chains/relay/contracts.ts";
import { addr, driver, mockNetwork, rpcContext } from "../solana/helpers.ts";
import { expectedFor, fixture } from "../relay/fixtures.ts";

afterEach(() => vi.unstubAllGlobals());

describe("a Solana deposit built from a verified Relay quote", () => {
  it("is one transaction of exactly the verified instructions, paid and signed by the wallet alone", async () => {
    const f = fixture("solana-usdc-to-bsc-usdt-10");
    const verdict = await verifyRelayQuote(f.response, expectedFor(f));
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    const step = verdict.steps[0]!;
    if (step.family !== "svm") throw new Error("expected a Solana step");

    mockNetwork({ rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }) } });
    const tx = await driver().buildInstructions(f.request.user, "deposit", step.instructions);
    expect(tx).toMatchObject({ label: "deposit", payload: { lastValidBlockHeight: 4242 } });

    const wire = getTransactionDecoder().decode(getBase64Encoder().encode((tx.payload as { txBase64: string }).txBase64));
    // One signature is required: the wallet's.
    expect(Object.keys(wire.signatures)).toEqual([f.request.user]);
    const message = getCompiledTransactionMessageDecoder().decode(wire.messageBytes) as unknown as {
      staticAccounts: string[];
      instructions: { programAddressIndex: number; data?: Uint8Array }[];
    };
    expect(message.staticAccounts[0]).toBe(f.request.user);
    expect(message.instructions).toHaveLength(step.instructions.length);
    // Relay's program is called once, with the data the checks read (amount and order id), unchanged.
    const programs = message.instructions.map((ix) => message.staticAccounts[ix.programAddressIndex]);
    expect(programs.filter((p) => p === RELAY_SOLANA.depositoryProgram)).toHaveLength(1);
    const call = message.instructions.find((ix) => message.staticAccounts[ix.programAddressIndex] === RELAY_SOLANA.depositoryProgram)!;
    expect(Buffer.from(call.data ?? []).toString("hex")).toBe(
      Buffer.from(step.instructions.find((i) => i.programId === RELAY_SOLANA.depositoryProgram)!.data).toString("hex"),
    );
  });

  it("refuses an empty list and an address that is not one", async () => {
    mockNetwork({ rpc: { getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 1 }) } });
    await expect(driver().buildInstructions(addr(1), "deposit", [])).rejects.toThrow(/at least one instruction/);
    await expect(driver().buildInstructions(addr(1), "deposit", [{ programId: "nope", keys: [], data: new Uint8Array() }])).rejects.toThrow(
      /Invalid Solana address/,
    );
  });
});
