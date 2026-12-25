import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import { RELAY_SOLANA } from "../../src/chains/relay/contracts.ts";
import { addr, driver, mockNetwork, rpcContext, simulation, tokenEntry } from "../solana/helpers.ts";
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

describe("a Solana deposit's simulation", () => {
  // Relay's program is upgradeable and the wallet signs its instruction as a writable signer: the static checks pin the accounts and
  // the amount it is called with, the simulation proves what it would actually take from the wallet.
  const f = fixture("solana-usdc-to-bsc-usdt-10");
  const user = f.request.user;
  const mint = f.request.originCurrency;
  const amount = BigInt(f.request.amount);
  const LAMPORTS = 1_000_000_000;

  async function simulated(over: Record<string, unknown>) {
    const verdict = await verifyRelayQuote(f.response, expectedFor(f));
    if (!verdict.ok) throw new Error(verdict.reason);
    const step = verdict.steps[0]!;
    if (step.family !== "svm") throw new Error("expected a Solana step");
    mockNetwork({
      rpc: {
        getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }),
        getFeeForMessage: () => rpcContext(5_000),
        getMinimumBalanceForRentExemption: () => 790_525, // 179 bytes, read 2026-12-24
        simulateTransaction: () => simulation({ preBalances: [LAMPORTS], postBalances: [LAMPORTS - 5_000], ...over }),
      },
    });
    const d = driver();
    const tx = await d.buildInstructions(user, "deposit", step.instructions, { mint, amount });
    return d.simulate(tx, user);
  }
  const spent = (by: bigint, other: Record<string, unknown> = {}) => ({
    preTokenBalances: [tokenEntry(1, mint, user, 50_000_000n)],
    postTokenBalances: [tokenEntry(1, mint, user, 50_000_000n - by)],
    ...other,
  });

  it("passes when the wallet's account of the coin gives exactly the amount and SOL pays only the fee", async () => {
    expect(await simulated(spent(amount))).toMatchObject({ ok: true });
  });

  it("is refused when it would take more of the coin than the amount", async () => {
    expect(await simulated(spent(amount + 1n))).toMatchObject({ ok: false, error: expect.stringMatching(/exactly/) });
  });

  it("is refused when another token of the wallet's would go down", async () => {
    const other = addr(91);
    const r = await simulated({
      preTokenBalances: [tokenEntry(1, mint, user, 50_000_000n), tokenEntry(2, other, user, 7n)],
      postTokenBalances: [tokenEntry(1, mint, user, 50_000_000n - amount), tokenEntry(2, other, user, 0n)],
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/other token/) });
  });

  it("is refused when it would take more SOL than the fee and the rent of the accounts it may open", async () => {
    const r = await simulated(spent(amount, { postBalances: [LAMPORTS - LAMPORTS / 10] }));
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/SOL/) });
  });

  it("cannot be proven without the balances: refused", async () => {
    const r = await simulated({ preTokenBalances: null, postTokenBalances: null });
    expect(r).toMatchObject({ ok: false });
  });
});
