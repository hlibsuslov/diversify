import { describe, expect, it } from "vitest";
import { walletDepositLinks } from "../src/features/wallets/wallet-deposit-links";

describe("wallet deposit links", () => {
  it("keeps single-network and explicit multi-network assignments without duplicating the home wallet", () => {
    const links = walletDepositLinks([
      { id: "weekly", name: "Weekly buys", walletId: "ethereum" },
      {
        id: "mixed",
        name: "Mixed basket",
        walletId: "ethereum",
        lanes: [{ walletId: "ethereum" }, { walletId: "bsc" }, { walletId: "bsc" }],
      },
    ]);

    expect([...links]).toEqual([
      [
        "ethereum",
        [
          { id: "weekly", name: "Weekly buys", role: "deposit" },
          { id: "mixed", name: "Mixed basket", role: "home" },
        ],
      ],
      ["bsc", [{ id: "mixed", name: "Mixed basket", role: "lane" }]],
    ]);
  });
});
