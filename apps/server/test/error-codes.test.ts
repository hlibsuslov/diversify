import { describe, expect, it } from "vitest";
import { classifyError, ERROR_CODES, errorCodeInfo, errorCodeOf, ErrorCodeInfo, UNKNOWN_ERROR_CODE } from "@diversify/shared";
import { errorMessage } from "../src/chains/registry.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { KyberApiError } from "../src/chains/evm/kyber-api.ts";
import { RelayError } from "../src/chains/relay/client.ts";
import { programFailure, SwapSimulationError } from "../src/chains/solana/program-error.ts";
import { normalizeError } from "../src/lib/errors.ts";
import { classifyFailure } from "../src/engine/failure.ts";

const codeOf = (text: string, hint?: string, area?: "buy" | "transfer") => classifyError({ text, hint, area }).code;

describe("error code catalog", () => {
  it("every entry is valid and unique, numbered 001, 002, … within its area", () => {
    const codes = ERROR_CODES.map((c) => c.code);
    for (const entry of ERROR_CODES) expect(ErrorCodeInfo.parse(entry)).toEqual(entry);
    expect(new Set(codes).size).toBe(codes.length);
    const next = new Map<string, number>();
    for (const code of codes.filter((c) => c !== UNKNOWN_ERROR_CODE)) {
      const [, area, n] = code.split("-");
      const want = (next.get(area ?? "") ?? 0) + 1;
      expect(Number(n), code).toBe(want);
      next.set(area ?? "", want);
    }
  });

  it("an unknown code reads as DVF-GEN-000", () => {
    expect(errorCodeInfo("DVF-XYZ-999").code).toBe(UNKNOWN_ERROR_CODE);
    expect(errorCodeInfo(null).code).toBe(UNKNOWN_ERROR_CODE);
    expect(errorCodeInfo("DVF-BUY-001").title).toBe("No route for this token");
  });
});

describe("classifyError: real errors as the engine records them", () => {
  it("Jupiter: no route, not tradable, rate limit, outage, other 4xx", () => {
    // Production, 2026-12-18 (KYIVx on Solana): the 400 Jupiter answers for a token with no market there.
    expect(codeOf(errorMessage(new JupiterError("Jupiter quote failed (HTTP 400): No routes found", 400, "NO_ROUTES_FOUND")))).toBe("DVF-BUY-001");
    expect(codeOf("Deferred: no route: Jupiter quote failed (HTTP 400): No routes found; returned to the pot")).toBe("DVF-BUY-001");
    expect(codeOf("Jupiter quote failed (HTTP 400): COULD_NOT_FIND_ANY_ROUTE")).toBe("DVF-BUY-001");
    expect(codeOf("Jupiter quote failed (HTTP 400): TOKEN_NOT_TRADABLE")).toBe("DVF-BUY-002");
    expect(codeOf("Jupiter rate limit reached (HTTP 429); configure a Jupiter API key for a higher limit")).toBe("DVF-PRV-001");
    expect(codeOf("Jupiter quote request failed: fetch failed")).toBe("DVF-PRV-002");
    expect(codeOf("Jupiter quote failed (HTTP 503): upstream")).toBe("DVF-PRV-002");
    expect(codeOf("Jupiter order quote has an unexpected shape")).toBe("DVF-PRV-004");
    expect(codeOf("Jupiter quote failed (HTTP 400): amount too small")).toBe("DVF-BUY-003");
  });

  it("Jupiter program errors from a simulation: 6001 is slippage, a venue's own error is the route's", () => {
    const slippage = new SwapSimulationError(
      "Simulation failed",
      "Instruction 3: custom program error: 0x1771",
      programFailure("Instruction 3: custom program error: 0x1771", [
        "Program JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4 failed: custom program error: 0x1771",
      ]),
    );
    expect(codeOf(errorMessage(slippage))).toBe("DVF-BUY-004");
    expect(codeOf('{"InstructionError":[3,{"Custom":6001}]}')).toBe("DVF-BUY-004");
    const venue = new SwapSimulationError(
      "Simulation failed",
      "Instruction 3: custom program error: 0x1772",
      programFailure("Instruction 3: custom program error: 0x1772", [
        "Program whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc failed: custom program error: 0x1772",
      ]),
    );
    expect(codeOf(errorMessage(venue))).toBe("DVF-BUY-005");
    const funds = new SwapSimulationError("Simulation failed", "insufficient lamports", programFailure("insufficient lamports"));
    expect(codeOf(errorMessage(funds))).toBe("DVF-FND-001");
    expect(codeOf("Deferred: the price kept moving past the quote: …; returned to the pot")).toBe("DVF-BUY-004");
  });

  it("KyberSwap: route not found (4008), token not found (4011), rate limit, refused, bad request", () => {
    expect(codeOf(errorMessage(new KyberApiError("KyberSwap /api/v1/routes failed (HTTP 400, code 4008): route not found", 400, 4008)))).toBe("DVF-BUY-001");
    // test/fixtures/kyber/error-token-not-found.json
    expect(codeOf("KyberSwap /api/v1/routes failed (HTTP 400, code 4011): token not found")).toBe("DVF-BUY-002");
    expect(codeOf("KyberSwap rate limit reached (HTTP 429)")).toBe("DVF-PRV-001");
    expect(codeOf("KyberSwap rate limit reached: cooling down for 12 s")).toBe("DVF-PRV-001");
    expect(codeOf("KyberSwap refused the request (HTTP 403)")).toBe("DVF-PRV-003");
    // test/fixtures/kyber/error-zero-amount.json
    expect(codeOf("KyberSwap /api/v1/routes failed (HTTP 400, code 4000): bad request")).toBe("DVF-BUY-003");
  });

  it("Relay: amount too low, rate limit, timeout; a transfer's no route is the bridge's", () => {
    expect(
      codeOf(
        new RelayError("http", "Relay quote request answered 400: Amount too low", { status: 400, errorCode: "AMOUNT_TOO_LOW" }).message,
        undefined,
        "transfer",
      ),
    ).toBe("DVF-BRG-002");
    expect(codeOf("Relay quote requests are rate limited (429) and still did after 3 retries")).toBe("DVF-PRV-001");
    expect(codeOf("Relay quote request took longer than 15000 ms")).toBe("DVF-PRV-002");
    expect(codeOf("No route between these chains", "no_route", "transfer")).toBe("DVF-BRG-001");
    expect(codeOf("Cross-chain execution is off", "cross_chain_disabled", "transfer")).toBe("DVF-BRG-003");
    expect(codeOf("Simulation failed (deposit): reverted. Nothing was deposited.", undefined, "transfer")).toBe("DVF-BRG-007");
  });

  it("RPC: the engine's normalized code decides; generic texts read the same", () => {
    const limited = normalizeError(new Error("HTTP error (429): Too Many Requests"));
    expect(codeOf(`Waiting for the network: ${limited.message}`, limited.code)).toBe("DVF-RPC-001");
    expect(codeOf("HTTP request failed. URL: https://mainnet.helius-rpc.com/?api-key=abc123 Status: 429")).toBe("DVF-RPC-001");
    expect(codeOf("The RPC provider refused the request (access denied).", "RPC_FORBIDDEN")).toBe("DVF-RPC-002");
    expect(codeOf("fetch failed: ECONNRESET")).toBe("DVF-RPC-003");
    expect(codeOf("The network didn't answer in time; trying again.", "RPC_TIMEOUT")).toBe("DVF-RPC-004");
    expect(codeOf("timed out")).toBe("DVF-RPC-004");
  });

  it("EVM and sending: reverts, funds, nonces, expiry", () => {
    expect(codeOf("Simulation failed (swap): execution reverted: STF")).toBe("DVF-BUY-007");
    expect(codeOf("Simulation failed: execution reverted: TRANSFER_FROM_FAILED (honeypot)")).toBe("DVF-BUY-007");
    expect(codeOf("execution reverted: Too little received")).toBe("DVF-BUY-004");
    expect(codeOf("insufficient funds for gas * price + value: balance 0, tx cost 1")).toBe("DVF-FND-001");
    expect(codeOf("nonce too low: next nonce 6, tx nonce 5")).toBe("DVF-TX-005");
    expect(codeOf("replacement transaction underpriced")).toBe("DVF-TX-005");
    expect(codeOf("Transaction expired before inclusion (max attempts reached)")).toBe("DVF-TX-004");
    expect(codeOf("Transaction simulation failed: Blockhash not found")).toBe("DVF-TX-004");
    expect(codeOf("On-chain failure (swap): execution reverted")).toBe("DVF-TX-006");
    expect(codeOf("KyberSwap's transaction fails the safety check: The swap pays someone other than the wallet")).toBe("DVF-BUY-015");
    expect(codeOf("Watch-only wallet: import its private key to trade")).toBe("DVF-TX-002");
    expect(codeOf("Live trading is not enabled")).toBe("DVF-TX-003");
  });

  it("buy checks and asset holds by their code", () => {
    expect(codeOf("Not bought: price impact 4.1% is above 2%", "price_impact")).toBe("DVF-BUY-008");
    expect(codeOf("the market is closed", "session_closed")).toBe("DVF-BUY-010");
    expect(codeOf("12% above the share", "premium")).toBe("DVF-BUY-011");
    expect(codeOf("halted by the issuer", "halted")).toBe("DVF-BUY-012");
    expect(codeOf("too thin", "low_liquidity")).toBe("DVF-BUY-009");
    expect(codeOf("fee over limit", "fee_limit")).toBe("DVF-FND-003");
    expect(codeOf("Balance is within the gas reserve (SOL)")).toBe("DVF-FND-002");
  });

  it("the engine's own failure class and the public code agree on what a token can't do", () => {
    const err = new JupiterError("Jupiter quote failed (HTTP 400): No routes found", 400, "NO_ROUTES_FOUND");
    expect(codeOf(errorMessage(err), classifyFailure(err).code)).toBe("DVF-BUY-001");
  });

  it("anything else is DVF-GEN-000; nothing recorded is no code", () => {
    expect(codeOf("something nobody has seen")).toBe(UNKNOWN_ERROR_CODE);
    expect(errorCodeOf(null)).toBeNull();
    expect(errorCodeOf("", null)).toBeNull();
    expect(errorCodeOf("Jupiter quote failed (HTTP 400): No routes found")).toBe("DVF-BUY-001");
  });
});

describe("classifyError never echoes secrets", () => {
  it("redacts keys in the query, the path, a WebSocket URL, bearer tokens and key parameters", () => {
    const cases = [
      "HTTP request failed. URL: https://mainnet.helius-rpc.com/?api-key=abc123SECRET Status: 429",
      "fetch failed: ECONNRESET at https://eth-mainnet.g.alchemy.com/v2/SECRETKEYINPATH",
      "WebSocket error at wss://solana-mainnet.quiknode.pro/SECRETTOKEN/ closed",
      "Authorization: Bearer SECRETBEARER refused",
      "retry with api_key=SECRETPARAM&x=1",
      "access_token=SECRETACCESS was rejected",
      "connect to https://user:SECRETPASS@rpc.example:8545/ failed",
    ];
    for (const text of cases) {
      const { detail } = classifyError({ text });
      expect(detail).not.toMatch(/SECRET/);
      expect(detail).not.toMatch(/https?:\/\/|wss?:\/\//);
    }
    expect(classifyError({ text: cases[0] }).detail).toBe("HTTP request failed. URL: mainnet.helius-rpc.com Status: 429");
  });

  it("cuts long texts", () => {
    expect(classifyError({ text: "x".repeat(1000) }).detail.length).toBeLessThanOrEqual(301);
  });
});
