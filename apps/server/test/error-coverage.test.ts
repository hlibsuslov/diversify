import { errorCodeInfo, errorCodeOf, UNKNOWN_ERROR_CODE } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { slippageRevert } from "../src/chains/evm/errors.ts";
import { MarketOffTwapError, NotTokenError, VaultPoolsNotAllowedError } from "../src/chains/evm/errors.ts";
import { DirectUnsupportedError } from "../src/chains/types.ts";
import { programFailure, SwapSimulationError } from "../src/chains/solana/program-error.ts";
import { applyLimits } from "../src/engine/limits.ts";
import { TurnTimeoutError } from "../src/lib/wallet-turn.ts";
import { VaultLockedError } from "../src/vault/vault.ts";

/**
 * Every failure text the engine records, read as its public code. The left column is the text as the source writes it (file named per
 * group); a new failure in one of these files gets a line here, so nothing the owner can meet reads "Unrecognised error".
 */
const defer = (reason: string) => `Deferred: ${reason}; returned to the pot`;

/** The text the driver records for a swap whose simulation logged these lines. */
const swapText = (logs: string[], venue?: string) => {
  const error = "Instruction 3: custom program error";
  return new SwapSimulationError("Simulation failed (swap)", error, { ...programFailure(error, logs), ...(venue ? { venue } : {}) }).message;
};
const jupiter = (code: number) => `Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x${code.toString(16)}`;
/** The executor's own refusal: the simulation went through and would have paid less than the floor. */
const belowMinimum = new SwapSimulationError("Simulation returned 5 below the minimum 10; not signing", "below the minimum", {
  programId: null,
  code: null,
  instruction: null,
  name: null,
  kind: "slippage",
}).message;
const DLMM_6020 = "Program dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n failed: custom program error: 0x1784";

const BUY: Record<string, readonly [string, string][]> = {
  "engine/buy-checks.ts": [
    [defer("no route: the DEX returned zero output"), "DVF-BUY-001"],
    [defer("kyberswap's quote can't be checked: no price of ours for what it buys"), "DVF-BUY-013"],
    [defer("kyberswap's quote can't be trusted: no price of ours, and it pays less than the best route"), "DVF-BUY-013"],
    [defer("uniswap-api's quote can't be trusted: no price of ours, and it can't be compared with the best route"), "DVF-BUY-013"],
    [defer("Quote pays $9.30 for $10.00, more than 3.00% below our own prices"), "DVF-BUY-016"],
    [
      defer(
        "Quote pays $1.80 for $2.00, more than 3.00% below our own prices; on a buy this small that is the route's fixed cost: about $6.67 or more per buy would pass",
      ),
      "DVF-BUY-016",
    ],
    [defer("Price impact 4.20% exceeds the 3.00% limit"), "DVF-BUY-008"],
    [defer("NVDA: the issuer halted trading"), "DVF-BUY-012"],
    [defer("NVDA: DEX price is 4.00% above the share price ($180.00), limit 2%"), "DVF-BUY-011"],
    [defer("NVDA: DEX price is 6.10% above the last close ($180.00), limit 5% while no current share price exists"), "DVF-BUY-011"],
    [defer("NVDA: no reference share price to check the premium"), "DVF-BUY-013"],
    [defer("Liquidity unknown; strategy requires a minimum"), "DVF-BUY-009"],
    [defer("Liquidity $12,000 is below the $50,000 minimum"), "DVF-BUY-009"],
    [defer("the network fee can't be estimated right now"), "DVF-FND-005"],
    [defer("the network fee can't be valued in dollars right now"), "DVF-FND-005"],
    [defer("fee ~$0.50 is too high for a $10.00 buy (over the 2% limit, $0.20)"), "DVF-FND-003"],
    [defer("fee ~$0.50 is over this $10.00 buy's share of the batch's fee budget ($0.20)"), "DVF-FND-003"],
  ],
  "tokens/reference-prices.ts and catalog.ts": [
    [defer("NVDA: no current reference share price from any source"), "DVF-BUY-013"],
    [defer("NVDA: no current extended-hours reference share price from any source"), "DVF-BUY-013"],
    [defer("NVDA: outside the regular US session two independent current reference prices are needed; 1 found"), "DVF-BUY-013"],
    [defer("NVDA: reference prices disagree by 3.10% (finnhub 180, pyth 186)"), "DVF-BUY-017"],
    [defer("NVDA: a corporate action changes the shares per token to 10 at 2026-12-22T14:30:00.000Z (split); buys wait until it applied"), "DVF-BUY-018"],
    [defer("NVDA: how many shares one token is can't be told (no multiplier)"), "DVF-BUY-013"],
    ["Waiting for the US market to open (stock leg): buys from 2026-12-21 14:30 UTC", "DVF-BUY-010"],
  ],
  "engine/executor.ts": [
    ["Wallet was deleted", "DVF-TX-002"],
    ["Wallet is disabled", "DVF-TX-009"],
    ["Waiting for the vault to be unlocked: nothing can be signed while it is locked", "DVF-TX-001"],
    ["Live trading is off, so this was not signed; nothing was sent", "DVF-TX-003"],
    ["Live trading is not enabled", "DVF-TX-003"],
    ["Signed, not sent: live trading is off", "DVF-TX-003"],
    ["Signed, not sent: emergency stop is on", "DVF-TX-012"],
    ["Not signed: emergency stop is on", "DVF-TX-012"],
    ["Watch-only wallet: import its private key to trade", "DVF-TX-002"],
    ["This network has no vault support configured", "DVF-TX-010"],
    ["The vault isn't deployed yet: sign the creation transaction in Wallets", "DVF-TX-010"],
    ["The vault owner paused the service", "DVF-TX-010"],
    ["The vault owner revoked this service's operator key", "DVF-TX-010"],
    ["The vault doesn't allow spending 0xabc; ask the owner to sign a policy update", "DVF-TX-010"],
    ["The vault doesn't allow buying 0xabc; sign the policy update in Wallets", "DVF-TX-010"],
    ["Strategy was disabled or deleted", "DVF-BUY-022"],
    ["USD price unavailable; USD limits can't be checked (retrying)", "DVF-FND-006"],
    ["Not bought: the conversion can't be valued in dollars right now, so its confirmed fee and premium limits can't be checked", "DVF-FND-006"],
    ["Not bought: the price moved below what the owner confirmed (at least 10 out for 5 in, less than the confirmed bound)", "DVF-BUY-004"],
    [
      defer(
        "direct delivery to 0x12…34 isn't available on this route (the output is not an SPL token) and this strategy doesn't allow buying first and sending on",
      ),
      "DVF-BUY-020",
    ],
    [defer("the recipient 0x12…34 is no longer in the address book"), "DVF-TX-011"],
    ["Destination 0x1234 is not in the address book", "DVF-TX-011"],
    ["Invalid destination address", "DVF-TX-011"],
    ["The swap doesn't say who it pays, and it was planned to pay 0x12; not signing", "DVF-BUY-015"],
    ["Balance 5 is below the transfer amount 10", "DVF-FND-001"],
    ["Balance is within the gas reserve (SOL); not forwarding it", "DVF-FND-002"],
    ["The wallet holds 0.001 SOL, not enough for this transfer's network fee (0.002 SOL); nothing was sent", "DVF-FND-001"],
    [
      "The recipient's account for this token was closed, and the free coin (0 SOL) is not enough for this transfer to open it again (0.00203928 SOL); nothing was sent",
      "DVF-FND-001",
    ],
    ["The wallet can't pay this withdrawal's network fee beside its full amount; nothing was sent", "DVF-FND-001"],
    ["Only 5 of USDC is credited to strategies on this wallet, not 10", "DVF-FND-001"],
    ["Operator 0x12 needs BNB for network fees", "DVF-FND-002"],
    ["Not enough SOL for network fees", "DVF-FND-002"],
    [defer("Not enough MOCK for network fees"), "DVF-FND-002"],
    ["Vault balance is zero", "DVF-FND-001"],
    ["Simulation failed (transfer): InsufficientFundsForRent { account_index: 0 }", "DVF-FND-002"],
    ['Simulation failed (swap): {"InsufficientFundsForRent":{"account_index":3}}', "DVF-FND-002"],
    ["Simulation failed (swap): InsufficientFundsForFee", "DVF-FND-002"],
    [defer("no route: Jupiter quote failed (HTTP 429)"), "DVF-PRV-001"],
    [defer("no route: Jupiter quote failed (HTTP 503)"), "DVF-PRV-002"],
    [defer("no route: Jupiter quote failed (HTTP 400): No routes found"), "DVF-BUY-001"],
    ["Token balance is zero", "DVF-FND-001"],
    ["Waiting for SOL on the wallet to pay network fees and account rent", "DVF-FND-002"],
    ["Simulation failed (swap): execution reverted", "DVF-BUY-007"],
    ["Simulation returned 5 below the minimum 10; not signing", "DVF-BUY-004"],
    [belowMinimum, "DVF-BUY-004"],
    [`${belowMinimum} (retrying)`, "DVF-BUY-004"],
    [defer(`the price kept moving past the quote: ${belowMinimum}`), "DVF-BUY-004"],
    ["Transaction expired before inclusion; retrying", "DVF-TX-004"],
    ["Transaction expired before inclusion (max attempts reached)", "DVF-TX-004"],
    ["The route kept needing preparation steps (swap); stopped after 3", "DVF-BUY-005"],
    ["Waiting for the network: The RPC provider is rate limiting requests; checking again in 30 s.", "DVF-RPC-001"],
    ["Waiting for the network: The network can't be reached right now; trying again.", "DVF-RPC-003"],
    ["Waiting for the network: The RPC provider is unavailable right now; another one is tried, then this again shortly.", "DVF-RPC-003"],
    ["The RPC provider rejected the request (HTTP 400).", "DVF-RPC-005"],
    ["The Solana network answered with an error (code -32602).", "DVF-RPC-005"],
    ["The transaction's data couldn't be read yet; it is checked again.", "DVF-TX-007"],
  ],
  "engine/scheduler.ts": [
    ["The vault is locked: buys can't be signed until it is unlocked; the money stays in the pot", "DVF-TX-001"],
    ["Paused until 14:05 UTC: retry storm: 12 buys planned in the last hour and none went through; the money stays in the pot", "DVF-BUY-023"],
    ["Paused until 14:05 UTC: fee ~$0.50 is too high for a $10.00 buy (over the 2% limit, $0.20)", "DVF-FND-003"],
    ["Paused until 00:00 UTC: Daily cap of $50 reached", "DVF-FND-004"],
    ["Waiting for a SOL price to check the fee limit", "DVF-FND-006"],
    ["Waiting for a USD price to check the minimum batch", "DVF-FND-006"],
    [
      "Waiting for SOL: each token new to the wallet needs ~0.002 SOL of account rent (a refundable deposit), more than the wallet can spare above its gas reserve",
      "DVF-FND-002",
    ],
    ["Waiting for more SOL: what the pot holds is within the gas reserve", "DVF-FND-002"],
    ["Waiting for the US market session: the pot's money is kept for NVDA; next check 2026-12-21 14:30 UTC", "DVF-BUY-010"],
    ["US market closed: the basket holds stocks, buying resumes 2026-12-21 14:30 UTC", "DVF-BUY-010"],
  ],
  "production log, 2026-12-21 (Solana)": [
    ['Simulation failed (swap): {"InstructionError":[3,{"Custom":6001}]}', "DVF-BUY-004"],
    // The program is not named and 6020 is in no table of ours: it failed on chain, and no cause is claimed.
    ['On-chain failure (swap): {"InstructionError":[3,{"Custom":6020}]}', "DVF-TX-006"],
    ["swap expired: 5Zm…", "DVF-TX-004"],
    ["transfer expired: 5Zm…", "DVF-TX-004"],
    ["swap could not be sent again: The Solana network answered with an error (code -32002).", "DVF-TX-008"],
    ["swap could not be sent again: The RPC provider is rate limiting requests; checking again in 30 s.", "DVF-RPC-001"],
    ["Attempt 1 failed: Quote is older than 30 seconds; request a new one", "DVF-BUY-019"],
    ["Attempt 1 failed: The order is older than 20 seconds; quoting again", "DVF-BUY-019"],
    ["Tracking ex_1: The RPC provider is rate limiting requests; checking again in 30 s.", "DVF-RPC-001"],
    ["Solana RPC HTTP 429 Too Many Requests", "DVF-RPC-001"],
    // The SDK's HTTP transport error without its decoder (@solana/errors, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR): 29 in 14 days.
    ["Attempt 1 failed: Solana error #8100002; Decode this error by running `npx @solana/errors decode -- 8100002`", "DVF-RPC-003"],
    // 6002 with no program named, and a pool's own 6016 (Raydium CLMM): neither is Jupiter's slippage.
    ['Simulation failed (swap): {"InstructionError":[3,{"Custom":6002}]}', "DVF-BUY-007"],
    [
      "Simulation failed: the venue program CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK failed, error 6016 (0x1780). A venue inside the route failed",
      "DVF-BUY-005",
    ],
    ["Jupiter quote failed (HTTP 400): The token IBMx is not tradable", "DVF-BUY-002"],
    ["Balance is within the gas reserve (SOL)", "DVF-FND-002"],
  ],
  "chains/solana/program-error.ts, engine/scheduler.ts (ADR 0008)": [
    [swapText(["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771"]), "DVF-BUY-004"],
    [`${swapText(["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771"])} (retrying)`, "DVF-BUY-004"],
    [
      defer(`the price kept moving past the quote: ${swapText(["Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771"])}`),
      "DVF-BUY-004",
    ],
    [swapText([DLMM_6020], "Meteora DLMM Pro"), "DVF-BUY-005"],
    [defer(`a venue in the route kept failing: ${swapText([DLMM_6020], "Meteora DLMM Pro")}`), "DVF-BUY-005"],
    ...[6016, 6020, 6022].map((code): [string, string] => [swapText([jupiter(code)]), "DVF-BUY-005"]),
    ...[6015, 6021].map((code): [string, string] => [swapText([jupiter(code)]), "DVF-BUY-006"]),
    // An EVM router's own word for the floor: no program and no number.
    [new SwapSimulationError("Simulation failed (swap)", "Too little received", slippageRevert("Too little received")!).message, "DVF-BUY-004"],
    [new SwapSimulationError("Simulation failed (swap)", "Return amount is not enough", slippageRevert("Return amount is not enough")!).message, "DVF-BUY-004"],
    ["Paused until 14:05 UTC: Not enough SOL for network fees", "DVF-FND-002"],
  ],
  "chains/evm, chains/solana": [
    ["Uniswap's transaction fails the safety check: The swap takes a fee", "DVF-BUY-015"],
    ["Jupiter's order fails the safety check: More than one fill instruction", "DVF-BUY-015"],
    ["Uniswap API refused the key (HTTP 401)", "DVF-PRV-003"],
    ["Jupiter /execute did not land the order (code -1000): Failed to land", "DVF-TX-004"],
  ],
};

const TRANSFER: Record<string, readonly [string, string][]> = {
  "engine/bridge.ts": [
    ["Not started in time; nothing was sent", "DVF-BRG-009"],
    ["No answer from the owner in 24 h; nothing was sent. A new proposal follows with a fresh quote", "DVF-BRG-009"],
    ["deposit reverted on chain: execution reverted. Nothing was deposited.", "DVF-TX-006"],
    ["The burn was replaced by another transaction and can never be mined. Nothing was burned.", "DVF-TX-005"],
    ["Source transactions kept expiring; nothing was burned.", "DVF-TX-004"],
    ["The wallet holds no key", "DVF-TX-002"],
    ["Wallet not found", "DVF-TX-002"],
    ["A disabled wallet can't take part in a bridge", "DVF-TX-009"],
  ],
  "engine/bridge-relay.ts": [
    ["The quote is too old to sign. Nothing was deposited.", "DVF-BRG-008"],
    ["The verified quote has no deposit step. Nothing was deposited.", "DVF-BRG-006"],
    ["This operation is not a Relay lane transfer. Nothing was deposited.", "DVF-BRG-006"],
    ["The wallets of this transfer are not both lanes of its strategy. Nothing was deposited.", "DVF-BRG-006"],
    ["The operation's recipient is not its destination wallet. Nothing was deposited.", "DVF-BRG-006"],
    ["The transfer's amount is not the sum of the credits it consumed. Nothing was deposited.", "DVF-BRG-006"],
    ["The quote's request id is not the one the operation was made with. Nothing was deposited.", "DVF-BRG-006"],
  ],
  "engine/bridge-cctp.ts, chains/cctp/iris.ts": [
    ["Circle's attestation service is rate limiting (429); retry later", "DVF-PRV-001"],
    ["Circle's attestation service (mainnet) is unreachable: fetch failed", "DVF-PRV-002"],
    ["Fee query answered 503", "DVF-PRV-002"],
    ["Attestation query answered something unexpected", "DVF-PRV-004"],
    ["Circle lists no fast transfer fee for this route", "DVF-BRG-001"],
    ["No CCTP route", "DVF-BRG-001"],
    ["Gave up after 5 failed attempts: The approval is mined but the node does not show the allowance yet. Nothing was burned.", "DVF-RPC-005"],
  ],
};

describe("every reachable failure has a specific code", () => {
  for (const [area, groups] of [
    ["buy", BUY],
    ["transfer", TRANSFER],
  ] as const)
    for (const [file, cases] of Object.entries(groups))
      it(`${area}: ${file}`, () => {
        for (const [text, code] of cases) {
          expect.soft(errorCodeOf(text, null, area), text).toBe(code);
          expect.soft(errorCodeInfo(code).code, code).toBe(code);
        }
      });

  it("a reason keeps its code inside the engine's own sentences: deferred to the pot, a pause, a warning, two lanes' reasons in one line", () => {
    for (const [text, code] of Object.values(BUY).flat()) {
      for (const said of [defer(text), `Paused until 14:05 UTC: ${text}`, `solana: ${text}; bsc: ${text}`]) expect.soft(errorCodeOf(said), said).toBe(code);
    }
    expect(errorCodeOf("Weekly: Not enough SOL for network fees. Send a little SOL to its wallet; its buys wait until then.")).toBe("DVF-FND-002");
  });

  it("the errors the code throws, built by their own classes", () => {
    const of = (err: Error) => errorCodeOf(err.message);
    expect(
      of(new MarketOffTwapError("The pool pays 5 but the vault's TWAP guard requires at least 6: the market is off its recent average, skip this trade")),
    ).toBe("DVF-BUY-021");
    expect(
      of(
        new VaultPoolsNotAllowedError(
          "The vault only routes through pools its owner allowlisted, and no route from A to B uses one: sign the policy update (setPools)",
          [],
        ),
      ),
    ).toBe("DVF-TX-010");
    expect(of(new NotTokenError("0xabc is not an ERC-20 token on BNB Smart Chain (decimals() failed)"))).toBe("DVF-BUY-002");
    expect(of(new DirectUnsupportedError("the output is not an SPL token mint"))).toBe("DVF-BUY-020");
    expect(of(new TurnTimeoutError("w1", 60_000))).toBe("DVF-RPC-004");
    expect(of(new VaultLockedError())).toBe("DVF-TX-001");
  });

  it("the limits' own refusals (engine/limits.ts)", () => {
    const base = {
      amountIn: 100n,
      usdIn: 10,
      depositUsd: null,
      minDepositUsd: null,
      minTradeUsd: null,
      maxTradeUsd: null,
      dailyCapUsd: null,
      spentTodayUsd: 0,
      globalMaxTradeUsd: null,
      globalDailyCapUsd: null,
      globalSpentTodayUsd: 0,
      liquidityCapUsd: null,
    };
    const codeOf = (patch: Partial<Parameters<typeof applyLimits>[0]>) => {
      const r = applyLimits({ ...base, ...patch });
      return r.ok ? null : errorCodeOf(r.reason);
    };
    expect(codeOf({ dailyCapUsd: 50, spentTodayUsd: 50 })).toBe("DVF-FND-004");
    expect(codeOf({ globalDailyCapUsd: 50, globalSpentTodayUsd: 50 })).toBe("DVF-FND-004");
    expect(codeOf({ minTradeUsd: 20 })).toBe("DVF-FND-004");
    expect(codeOf({ minDepositUsd: 20, depositUsd: 10 })).toBe("DVF-FND-004");
    expect(codeOf({ usdIn: null, dailyCapUsd: 50 })).toBe("DVF-FND-006");
  });

  it("a venue's own error 6001 is the venue's, not Jupiter's slippage", () => {
    const raw = "Instruction 3: custom program error: 0x1771";
    const venue = new SwapSimulationError(
      "Simulation failed",
      raw,
      programFailure(raw, ["Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc failed: custom program error: 0x1771"]),
    );
    expect(errorCodeOf(venue.message)).toBe("DVF-BUY-005");
  });

  it("notes that are no failure carry no code: a restart, a cancel, a wait for a sibling, money still gathering", () => {
    for (const text of [
      "Restarted before signing; re-quoting",
      "Cancelled: superseded by a change of the strategy's configuration",
      "Cancelled by the owner; nothing was sent",
      "Cancelled: the recipient was removed from the address book",
      "Its API key was revoked",
      "Its API key has expired",
      "Its API key may no longer send from this wallet",
      "Waiting for the other assets of this withdrawal to go first",
      "Not bought: its money was already returned to the pot",
      "Accumulating: $3.00 in the pot, the smallest buy within the 2% fee limit is $12.00 (network fee ~$0.24 a buy)",
      "Accumulating: $2.00 in the pot, the smallest buy within the 2% fee limit is $2.52 (the route costs more gas than a typical swap)",
      "The pot is empty",
      "Next run 2026-12-22 12:00 UTC",
    ])
      expect(errorCodeOf(text), text).toBeNull();
    // A hint still counts, and so does a text nobody knows.
    expect(errorCodeOf("something nobody has seen")).toBe(UNKNOWN_ERROR_CODE);
  });
});
