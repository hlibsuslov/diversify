import { getBase64Encoder, getTransactionDecoder } from "@solana/kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { assertSafeSweepTx, messageFeeLamports, type SweepIntent } from "../../src/chains/solana/swap-guard.ts";
import type { PreparedTx } from "../../src/chains/types.ts";
import { pda } from "./direct-world.ts";
import {
  addr,
  driver,
  mockNetwork,
  parsedMint,
  parsedTokenAccount,
  parsedTx,
  rpcContext,
  simulation,
  TOKEN_2022,
  TOKEN_PROGRAM,
  tokenEntry,
} from "./helpers.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const WALLET = generateSolanaKey();
const COLD = addr(200);
const MINTS = Array.from({ length: 8 }, (_, i) => addr(100 + i));
const RENT = 2_039_280;

interface Token {
  program?: string;
  extensions?: { extension: string; state?: unknown }[];
  held?: bigint;
  state?: string;
  /** The recipient has an account already. */
  open?: boolean;
}

async function network(tokens: Record<string, Token> = {}, rpc: Record<string, (params: unknown[]) => unknown> = {}) {
  const accounts = new Map<string, unknown>();
  for (const mint of MINTS) {
    const t = tokens[mint] ?? {};
    const program = t.program ?? TOKEN_PROGRAM;
    accounts.set(
      await pda(WALLET.address, mint, program),
      parsedTokenAccount({ program, mint, owner: WALLET.address, amount: t.held ?? 1_000n, state: t.state }),
    );
    if (t.open) accounts.set(await pda(COLD, mint, program), parsedTokenAccount({ program, mint, owner: COLD }));
  }
  return mockNetwork({
    rpc: {
      getAccountInfo: ([mint]) => {
        const t = tokens[mint as string] ?? {};
        return rpcContext(parsedMint({ program: t.program, extensions: t.extensions }));
      },
      getMultipleAccounts: ([list]) => rpcContext((list as string[]).map((a) => accounts.get(a) ?? null)),
      getMinimumBalanceForRentExemption: () => RENT,
      getLatestBlockhash: () => rpcContext({ blockhash: addr(77), lastValidBlockHeight: 4242 }),
      getFeeForMessage: () => rpcContext(5_000),
      simulateTransaction: () => simulation(),
      ...rpc,
    },
  });
}

const items = (n: number) => MINTS.slice(0, n).map((asset, i) => ({ asset, amount: BigInt(i + 1) }));
const decoded = (tx: PreparedTx, variant: "standard" | "fast" = "fast") =>
  getTransactionDecoder().decode(getBase64Encoder().encode((tx.payload as { variants: Record<string, string> }).variants[variant]!));
const intent = (n: number, over: Partial<SweepIntent> = {}): SweepIntent => ({
  wallet: WALLET.address,
  recipient: COLD,
  items: items(n).map((i) => ({ mint: i.asset, tokenProgram: TOKEN_PROGRAM, amount: i.amount, decimals: 6 })),
  maxPriorityLamports: 1_000_000,
  ...over,
});

describe("a sweep: several tokens to one recipient in one transaction", () => {
  it("carries six tokens that all need an account opened, within the size limit, and says what it costs", async () => {
    await network();
    const sweep = await driver().buildSweep(WALLET.address, COLD, items(8), "standard");
    expect(sweep.included).toEqual([0, 1, 2, 3, 4, 5]);
    expect(sweep.alone).toEqual([]);
    const { fast } = (sweep.tx!.payload as { variants: { fast: string } }).variants;
    expect(Buffer.from(fast, "base64").length).toBeLessThanOrEqual(1232);
    await expect(assertSafeSweepTx(decoded(sweep.tx!), intent(6))).resolves.toBeUndefined();
    expect(sweep.coin).toBe(messageFeeLamports(decoded(sweep.tx!, "standard")) + BigInt(6 * RENT));
  });

  it("reads the balances no earlier than the block it is told: a node that is behind would show the token as missing", async () => {
    const net = await network();
    await driver().buildSweep(WALLET.address, COLD, items(2), "standard", { atHeight: 4_321n });
    const read = net.calls("getMultipleAccounts").find((c) => (c.params[0] as string[]).length === 4);
    expect(read?.params[1]).toMatchObject({ minContextSlot: 4_321 });
  });

  it("counts rent only for the accounts the recipient lacks", async () => {
    await network({ [MINTS[0]!]: { open: true } });
    const sweep = await driver().buildSweep(WALLET.address, COLD, items(2), "economy");
    expect(sweep.coin).toBe(5_000n + BigInt(RENT));
  });

  it("leaves out what can't go with others, and carries both token programs", async () => {
    await network({
      [MINTS[0]!]: { program: TOKEN_2022, extensions: [{ extension: "transferHook", state: { programId: addr(9), authority: null } }] },
      [MINTS[1]!]: { state: "frozen" },
      [MINTS[2]!]: { held: 2n },
      [MINTS[3]!]: { program: TOKEN_2022 },
    });
    const sweep = await driver().buildSweep(WALLET.address, COLD, items(5), "standard");
    expect(sweep.included).toEqual([3, 4]);
    expect(sweep.alone.map((a) => a.index).sort()).toEqual([0, 1, 2]);
    const i = intent(5);
    const planned = [{ ...i.items[3]!, tokenProgram: TOKEN_2022 }, i.items[4]!];
    await expect(assertSafeSweepTx(decoded(sweep.tx!), { ...i, items: planned })).resolves.toBeUndefined();
  });

  it("names the token whose transfer fails in the simulation", async () => {
    await network({}, { simulateTransaction: () => simulation({ err: { InstructionError: [5, { Custom: 17 }] } }) });
    const sweep = await driver().buildSweep(WALLET.address, COLD, items(4), "standard");
    expect(await driver().simulate(sweep.tx!, WALLET.address)).toMatchObject({ ok: false, failedItem: 2 });
  });

  it("is signed only as planned, after the last look", async () => {
    await network();
    const d = driver();
    const { tx } = await d.buildSweep(WALLET.address, COLD, items(3), "standard");
    const key = WALLET.secret;
    await expect(d.sign(tx!, key, { feeLevel: "standard" })).resolves.toMatchObject({ validity: { lastValidHeight: "4242" } });
    const stop = () => {
      throw new Error("stopped");
    };
    await expect(d.sign(tx!, key, { feeLevel: "standard", beforeSign: stop })).rejects.toThrow("stopped");
    const payload = tx!.payload as { sweep: { recipient: string; items: { amount: string }[] } };
    const swapped = { ...tx!, payload: { ...payload, sweep: { ...payload.sweep, recipient: addr(201) } } };
    await expect(d.sign(swapped, key, { feeLevel: "standard" })).rejects.toThrow(/other accounts/);
    expect(await d.simulate(swapped, WALLET.address)).toMatchObject({ ok: false, error: expect.stringContaining("Safety check failed") });
  });

  it("the guard refuses another recipient, amount, order, count, payer or priority fee", async () => {
    await network();
    const { tx } = await driver().buildSweep(WALLET.address, COLD, items(3), "standard");
    const ok = intent(3);
    const bad: [string, Partial<SweepIntent>][] = [
      ["recipient", { recipient: addr(201) }],
      ["wallet", { wallet: addr(202) }],
      ["amount", { items: ok.items.map((i, n) => (n === 1 ? { ...i, amount: i.amount + 1n } : i)) }],
      ["decimals", { items: ok.items.map((i, n) => (n === 1 ? { ...i, decimals: 7 } : i)) }],
      ["order", { items: [...ok.items].reverse() }],
      ["fewer planned", { items: ok.items.slice(0, 2) }],
      ["more planned", { items: intent(4).items }],
      ["twice", { items: [ok.items[0]!, ok.items[0]!, ok.items[2]!] }],
      ["program", { items: ok.items.map((i, n) => (n === 0 ? { ...i, tokenProgram: TOKEN_2022 } : i)) }],
      ["priority", { maxPriorityLamports: 0 }],
    ];
    for (const [what, over] of bad) await expect(assertSafeSweepTx(decoded(tx!), { ...ok, ...over }), what).rejects.toThrow();
  });

  it("reads what the recipient got of every token, and the rent of the account each opened, from one answer", async () => {
    const meta = {
      err: null,
      fee: 5_000,
      preBalances: [10_000_000, 0, 0, 0, 2_039_280],
      postBalances: [7_955_720, 0, 2_039_280, 0, 2_039_280],
      preTokenBalances: [tokenEntry(1, MINTS[0]!, WALLET.address, 10), tokenEntry(3, MINTS[1]!, WALLET.address, 20), tokenEntry(4, MINTS[1]!, COLD, 1)],
      postTokenBalances: [
        tokenEntry(1, MINTS[0]!, WALLET.address, 0),
        tokenEntry(2, MINTS[0]!, COLD, 10),
        tokenEntry(3, MINTS[1]!, WALLET.address, 0),
        tokenEntry(4, MINTS[1]!, COLD, 20),
      ],
    };
    const net = await network(
      {},
      {
        getBlockHeight: () => 4_000,
        getSignatureStatuses: () => rpcContext([{ slot: 9, confirmations: 1, err: null, confirmationStatus: "confirmed" }]),
        getTransaction: () => ({
          ...parsedTx({ slot: 9, signers: [WALLET.address], others: [addr(41), addr(42), addr(43), addr(44)], pre: [], post: [] }),
          meta,
        }),
      },
    );
    const d = driver();
    const { tx } = await d.buildSweep(WALLET.address, COLD, items(2), "standard");
    const signed = await d.sign(tx!, WALLET.secret, { feeLevel: "standard" });
    const status = await d.getTxStatus(signed, { owner: COLD, asset: MINTS[0]!, also: [MINTS[1]!] });
    expect(status).toMatchObject({ state: "confirmed", fee: 2_044_280n, amountOut: 10n, alsoOut: [19n], rents: [2_039_280n, 0n] });
    expect(net.calls("getTransaction")).toHaveLength(1);
  });
});
