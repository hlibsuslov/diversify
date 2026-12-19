import { describe, expect, it } from "vitest";
import { TurnTimeoutError, walletTurn } from "../src/lib/wallet-turn.ts";

describe("a wallet's turn", () => {
  it("a turn that hangs past its timeout is given up: the caller is told, the next one runs, and the hung one sees it was dropped", async () => {
    let signal: AbortSignal | null = null;
    const hung = walletTurn(
      "w1",
      async (s) => {
        signal = s;
        await new Promise(() => {});
      },
      { timeoutMs: 30 },
    );
    await expect(hung).rejects.toBeInstanceOf(TurnTimeoutError);
    expect(signal!.aborted).toBe(true);
    await expect(walletTurn("w1", async () => "next")).resolves.toBe("next");
  });

  it("without a timeout it waits as before", async () => {
    const order: string[] = [];
    await Promise.all([
      walletTurn("w2", async () => {
        await new Promise((r) => setTimeout(r, 20));
        order.push("first");
      }),
      walletTurn("w2", async () => order.push("second")),
    ]);
    expect(order).toEqual(["first", "second"]);
  });
});
