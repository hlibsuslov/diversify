import { describe, expect, it } from "vitest";
import { JUPITER_V6, SwapSimulationError, programFailure } from "../../src/chains/solana/program-error.ts";
import { classifyFailure } from "../../src/engine/failure.ts";

const WHIRLPOOL = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
// What Jupiter reported in the incident: the code alone, no program.
const INCIDENT = '{"InstructionError":[3,{"Custom":6002}]} Error processing Instruction 3: custom program error: 0x1772';

const logs = (failing: string, error: string) => [
  `Program ${JUPITER_V6} invoke [1]`,
  `Program ${failing} invoke [2]`,
  `Program ${failing} failed: ${error}`,
  `Program ${JUPITER_V6} failed: ${error}`,
];

describe("which program failed a simulated swap", () => {
  it("names the venue inside the route, not Jupiter, when the logs show the error came from it", () => {
    const f = programFailure(INCIDENT, logs(WHIRLPOOL, "custom program error: 0x1772"));
    expect(f).toEqual({ programId: WHIRLPOOL, code: 6002, instruction: 3, name: null, kind: "route" });
  });

  it("reads Jupiter's own documented errors, and only those", () => {
    const slip = programFailure("Error processing Instruction 3: custom program error: 0x1771", [
      `Program ${JUPITER_V6} invoke [1]`,
      `Program ${JUPITER_V6} failed: custom program error: 0x1771`,
    ]);
    expect(slip).toMatchObject({ programId: JUPITER_V6, code: 6001, name: "SlippageToleranceExceeded", kind: "slippage" });
    // 6002 is not in Jupiter's documented list: it is not guessed.
    const undocumented = programFailure(INCIDENT, [`Program ${JUPITER_V6} invoke [1]`, `Program ${JUPITER_V6} failed: custom program error: 0x1772`]);
    expect(undocumented).toMatchObject({ programId: JUPITER_V6, code: 6002, name: null, kind: "unknown" });
  });

  it("without logs knows only the code, and says the cause is unknown", () => {
    expect(programFailure(INCIDENT)).toEqual({ programId: null, code: 6002, instruction: 3, name: null, kind: "unknown" });
  });

  it("recognises a wallet that can't pay", () => {
    expect(programFailure("Error processing Instruction 2: custom program error: 0x1", ["Transfer: insufficient lamports 100, need 2039280"]).kind).toBe(
      "funds",
    );
  });
});

describe("what the engine does with it", () => {
  const err = (error: string, l: string[] = []) => new SwapSimulationError("Jupiter simulated the swap and it fails", error, programFailure(error, l));

  it("retries a slippage or venue failure with a fresh quote, as a market condition (the token waits after a few, not the strategy)", () => {
    expect(classifyFailure(err(INCIDENT, logs(WHIRLPOOL, "custom program error: 0x1772")))).toEqual({
      class: "market",
      code: "swap_route",
      retryable: true,
    });
    expect(classifyFailure(err(INCIDENT))).toEqual({ class: "market", code: "swap_unknown", retryable: true });
  });

  it("sets the token aside at once when a token account is wrong, and stops when the wallet can't pay", () => {
    const account = err("custom program error: 0x1789", [`Program ${JUPITER_V6} failed: custom program error: 0x1789`]);
    expect(classifyFailure(account)).toEqual({ class: "asset", code: "token_account", retryable: false });
    expect(classifyFailure(err("x", ["insufficient lamports"]))).toEqual({ class: "financial", code: "insufficient_funds", retryable: false });
  });

  it("explains the failure in words, naming the program and the code", () => {
    expect(err(INCIDENT, logs(WHIRLPOOL, "custom program error: 0x1772")).message).toMatch(
      new RegExp(`the venue program ${WHIRLPOOL} failed, error 6002 \\(0x1772\\)\\. A venue inside the route failed`),
    );
  });
});
