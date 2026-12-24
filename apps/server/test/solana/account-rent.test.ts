import { afterEach, describe, expect, it, vi } from "vitest";
import { addr, driver, mockNetwork, parsedMint, parsedTokenAccount, rpcContext, RpcError } from "./helpers.ts";
import { pda } from "./direct-world.ts";

/** What a wallet locks for the token accounts of a whole basket (accountSetupCosts): read in two requests, and the same as one by one. */

const WALLET = addr(9);
const [HELD, NEW, NO_MINT] = [addr(101), addr(102), addr(103)];

afterEach(() => vi.unstubAllGlobals());

async function network(batched = true) {
  const held = String(await pda(WALLET, HELD));
  const at = (key: string) =>
    key === HELD || key === NEW ? parsedMint() : key === held ? parsedTokenAccount({ mint: HELD, owner: WALLET, amount: 1n }) : null;
  return mockNetwork({
    rpc: {
      getAccountInfo: ([key]) => rpcContext(at(String(key))),
      getMultipleAccounts: ([keys]) => (batched ? rpcContext((keys as string[]).map(at)) : new RpcError(-32000, "not here")),
      getMinimumBalanceForRentExemption: () => 2_039_280,
    },
  });
}

describe("the account rent of a basket", () => {
  it("is what each token costs alone, in two requests for all of them", async () => {
    const alone = await network();
    const one = driver();
    const expected = new Map<string, bigint>();
    for (const t of [HELD, NEW, NO_MINT]) expected.set(t, await one.accountSetupCost(WALLET, t));
    expect([...expected.values()]).toEqual([0n, 2_039_280n, 0n]);
    expect(alone.calls("getAccountInfo")).toHaveLength(5);

    const net = await network();
    expect(await driver().accountSetupCosts(WALLET, [HELD, NEW, NO_MINT])).toEqual(expected);
    expect(net.calls("getMultipleAccounts")).toHaveLength(2);
    // Only what the batch could not tell is asked alone, as before.
    expect(net.calls("getAccountInfo").map((c) => c.params[0])).toEqual([NO_MINT]);
  });

  it("asks nothing again for accounts it knows, and one token alone as before", async () => {
    const net = await network();
    const d = driver();
    await d.accountSetupCosts(WALLET, [HELD, NEW]);
    const asked = net.rpcCalls.length;
    await d.accountSetupCosts(WALLET, [HELD, NEW]);
    expect(net.rpcCalls).toHaveLength(asked);
    await driver().accountSetupCosts(WALLET, [NEW]);
    expect(net.calls("getMultipleAccounts")).toHaveLength(2);
  });

  it("fails when the node can't tell, so that the batch waits instead of guessing", async () => {
    await network(false);
    await expect(driver().accountSetupCosts(WALLET, [HELD, NEW])).rejects.toThrow();
  });
});
