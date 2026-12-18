import { describe, expect, it } from "vitest";
import { verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import { relayOrderId } from "../../src/chains/relay/order.ts";
import { RelayQuoteSchema, RelayQuoteV3Schema } from "../../src/chains/relay/schema.ts";
import { deriveV3, type V2Answer } from "./derive-v3.ts";
import { expectedFor, fixture, loadFixtures, loadV3Fixtures, moveOf, type RelayFixture, v3Fixture } from "./fixtures.ts";

const ETH_TO_SOL = "ethereum-usdc-to-solana-usdc-10";
const SOL_TO_BSC = "solana-usdc-to-bsc-usdt-10";

// A quote bent field by field: the tests reach into it freely, so it is not typed.
// biome-ignore lint/suspicious/noExplicitAny: a test double
type Loose = Record<string, any>;
const v3Of = (name = ETH_TO_SOL): Loose => structuredClone(v3Fixture(name).response) as Loose;
const refusal = (answer: unknown): string => {
  const parsed = RelayQuoteV3Schema.safeParse(answer);
  expect(parsed.success, "the quote should have been refused").toBe(false);
  return parsed.success ? "" : parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
};

describe("the derived /quote/v3 fixtures", () => {
  it("are marked as derived, one for each recorded /quote/v2 answer", () => {
    const recorded = loadFixtures().map((f) => f.name);
    expect(loadV3Fixtures().map((f) => f.name)).toEqual(recorded);
    for (const f of loadV3Fixtures()) {
      expect(f.derived, f.name).toBe(true);
      expect(f.derivedFrom, f.name).toBe(`relay/${f.name}.json`);
      expect(f.request.includeProtocolData, f.name).toBe(true);
    }
  });

  it.each(loadFixtures().map((f) => [f.name, f] as const))("are what the derivation gives for the recording: %s", (name, recorded) => {
    expect(v3Fixture(name).response).toEqual(JSON.parse(JSON.stringify(deriveV3(recorded.response as V2Answer))));
  });

  it("have the v3 shape: flat steps, the new fees, the origin gas on top", () => {
    for (const f of loadV3Fixtures()) {
      const q = f.response as Loose;
      expect(q.deprecation, f.name).toBeUndefined();
      expect(q.details.expandedPriceImpact, f.name).toBeUndefined();
      expect(Object.keys(q.fees).sort(), f.name).toEqual(["app", "currency", "execution", "platform", "sponsored", "swap"]);
      expect(q.originGas.amountUsd, f.name).toBeDefined();
      for (const step of q.steps) {
        expect(step.items, f.name).toBeUndefined();
        expect(step.requestId, f.name).toBeUndefined();
        expect(step.status, f.name).toBe("incomplete");
      }
    }
  });
});

describe("a /quote/v3 answer, normalised", () => {
  it.each(loadFixtures().map((f) => [f.name, f] as const))("reads as exactly the quote its /quote/v2 original reads as: %s", (name, recorded) => {
    const fromV2 = RelayQuoteSchema.parse(recorded.response);
    const fromV3 = RelayQuoteV3Schema.parse(v3Fixture(name).response);
    expect(fromV3).toEqual(fromV2);
  });

  it.each(loadFixtures().map((f) => [f.name, f] as const))(
    "verifies exactly as the original does, with the same order id: %s",
    async (name, recorded: RelayFixture) => {
      const fromV2 = await verifyRelayQuote(RelayQuoteSchema.parse(recorded.response), expectedFor(recorded));
      const v3 = v3Fixture(name);
      const quote = RelayQuoteV3Schema.parse(v3.response);
      const fromV3 = await verifyRelayQuote(quote, expectedFor(v3));
      expect(fromV2.ok, fromV2.ok ? "" : fromV2.reason).toBe(true);
      expect(fromV3).toEqual(fromV2);
      if (!fromV3.ok) return;
      // The deposit carries the hash of the order we read, whichever endpoint it came from.
      expect(fromV3.orderId.toLowerCase()).toBe(quote.protocol?.v2.orderId.toLowerCase());
      expect(relayOrderId(quote.protocol!.v2.orderData).toLowerCase()).toBe(fromV3.orderId.toLowerCase());
    },
  );

  it("keeps the refusals of the checks: a v3 quote for another amount is refused as the v2 one is", async () => {
    const v3 = v3Fixture(ETH_TO_SOL);
    const quote = RelayQuoteV3Schema.parse(v3.response);
    const verdict = await verifyRelayQuote(quote, expectedFor(v3, { amount: moveOf(v3).amount + 1n }));
    expect(verdict).toMatchObject({ ok: false, code: "route_mismatch" });
  });

  it("takes the origin gas from the top of the answer, and leaves it out when Relay has none or does not know it", () => {
    expect(RelayQuoteV3Schema.parse(v3Of()).fees).toEqual({ gas: { amountUsd: "0.033752" } });
    const unknown = v3Of();
    unknown.originGas.amountUsd = null;
    expect(RelayQuoteV3Schema.parse(unknown).fees).toBeUndefined();
    const absent = v3Of();
    delete absent.originGas;
    expect(RelayQuoteV3Schema.parse(absent).fees).toBeUndefined();
    const nulls = v3Of();
    nulls.fees.execution = { usd: null, amount: null, amountFormatted: null };
    expect(RelayQuoteV3Schema.parse(nulls).requestId).toBe(nulls.requestId);
  });

  it("accepts what v3 adds that does not matter: the order's signature and hub, no check, no deposit address, a finished approval", () => {
    const q = v3Of();
    q.protocol.v2.hubType = "onchain";
    q.protocol.v2.orderSignature = `0x${"11".repeat(65)}`;
    delete q.steps[1].check;
    q.steps[0].depositAddress = null;
    q.steps[1].depositAddress = "";
    q.steps[0].status = "complete";
    q.warnings = [];
    q.feeSponsorship = null;
    const parsed = RelayQuoteV3Schema.parse(q);
    expect(parsed.steps.map((s) => s.id)).toEqual(["approve", "deposit"]);
    expect(JSON.stringify(parsed)).not.toContain("orderSignature");
  });

  it("works for a Solana origin too (one deposit step)", () => {
    const parsed = RelayQuoteV3Schema.parse(v3Of(SOL_TO_BSC));
    expect(parsed.steps).toHaveLength(1);
    expect(parsed.steps[0]).toMatchObject({ id: "deposit", kind: "transaction" });
    expect(parsed).toEqual(RelayQuoteSchema.parse(fixture(SOL_TO_BSC).response));
  });
});

describe("a /quote/v3 answer that is not understood is refused, not guessed", () => {
  it("refuses a step id other than approve and deposit", () => {
    for (const id of ["authorize", "swap", "send", "approval", "authorize1"]) {
      const q = v3Of();
      q.steps[1].id = id;
      expect(refusal(q), id).toContain("steps.1.id");
    }
  });

  it("refuses a signature step, whatever its id", () => {
    const q = v3Of();
    q.steps.unshift({
      id: "authorize",
      action: "Sign",
      description: "Sign a permit",
      kind: "signature",
      status: "incomplete",
      data: { sign: { signatureKind: "eip191", message: "x" }, post: { endpoint: "/execute/permits/v2", method: "POST", body: {} } },
    });
    const why = refusal(q);
    expect(why).toContain("steps.0.id");
    expect(why).toContain("steps.0.kind");
    const asDeposit = v3Of();
    asDeposit.steps[1].kind = "signature";
    expect(refusal(asDeposit)).toContain("no signature steps");
  });

  it("refuses repeated, reordered or extra steps", () => {
    const twice = v3Of();
    twice.steps.unshift(structuredClone(twice.steps[0]));
    expect(refusal(twice)).toContain("only an approval then a deposit");
    const reordered = v3Of();
    reordered.steps.reverse();
    expect(refusal(reordered)).toContain("only an approval then a deposit");
    const lone = v3Of();
    lone.steps = [lone.steps[0]];
    expect(refusal(lone)).toContain("only an approval then a deposit");
    const many = v3Of();
    many.steps.push(...Array.from({ length: 8 }, () => structuredClone(many.steps[1])));
    expect(refusal(many)).toContain("steps");
    const empty = v3Of();
    empty.steps = [];
    expect(refusal(empty)).toContain("steps");
  });

  it("refuses a deposit that is not open", () => {
    const q = v3Of();
    q.steps[1].status = "complete";
    expect(refusal(q)).toContain("the deposit step is not open");
  });

  it("refuses a step that still has v2's items, or any key it does not know", () => {
    const items = v3Of();
    items.steps[1].items = [{ status: "incomplete", data: items.steps[1].data }];
    expect(refusal(items)).toContain("items");
    const extra = v3Of();
    extra.steps[1].requestId = extra.requestId;
    expect(refusal(extra)).toContain("steps.1");
    const unknownKey = v3Of();
    unknownKey.steps[0].callbackUrl = "https://example.org/";
    expect(refusal(unknownKey)).toContain("steps.0");
  });

  it("refuses a deposit address, and a status check that is not a GET", () => {
    const address = v3Of();
    address.steps[1].depositAddress = {
      address: "0x0000000000000000000000000000000000000001",
      type: "open",
      depositor: null,
      depositTxHash: null,
      recoveryAddress: null,
    };
    expect(refusal(address)).toContain("depositAddress");
    const id = v3Of();
    id.steps[1].depositAddressId = "da_1";
    expect(refusal(id)).toContain("steps.1");
    const check = v3Of();
    check.steps[1].check.method = "POST";
    expect(refusal(check)).toContain("check");
  });

  it("refuses data that is neither an EVM transaction nor a Solana one", () => {
    const q = v3Of();
    q.steps[1].data = { to: "0x1", note: "no calldata" };
    expect(refusal(q)).toContain("steps.1.data");
  });

  it("refuses fees it does not model: an app fee, a sponsorship, a component it does not know, one that is missing", () => {
    const app = v3Of();
    app.fees.app = { usd: "-0.5", amount: "500000", amountFormatted: "0.5" };
    expect(refusal(app)).toContain("fees.app");
    const sponsored = v3Of();
    sponsored.fees.sponsored = { usd: "0.02", amount: "20000", amountFormatted: "0.02" };
    expect(refusal(sponsored)).toContain("fees.sponsored");
    const unknown = v3Of();
    unknown.fees.rent = { usd: "-0.1", amount: "100000", amountFormatted: "0.1" };
    expect(refusal(unknown)).toContain("fees");
    const missing = v3Of();
    delete missing.fees.platform;
    expect(refusal(missing)).toContain("fees.platform");
    const v2Fees = v3Of();
    v2Fees.fees = { gas: {}, relayer: {}, relayerGas: {}, relayerService: {}, app: {}, subsidized: {} };
    expect(refusal(v2Fees)).toContain("fees");
  });

  it("refuses a quote that carries sponsorship or warnings, which were not asked for", () => {
    const sponsorship = v3Of();
    sponsorship.feeSponsorship = { quoted: { selectedComponents: ["execution"] } };
    expect(refusal(sponsorship)).toContain("feeSponsorship");
    const warnings = v3Of();
    warnings.warnings = [{ code: "FIXED_RATE_NOT_APPLIED", message: "fixedRate was not applied to this quote." }];
    expect(refusal(warnings)).toContain("warnings");
  });

  it("refuses another protocol hub, a missing request id, and amounts that are not whole base units", () => {
    const hub = v3Of();
    hub.protocol.v2.hubType = "offchain";
    expect(refusal(hub)).toContain("hubType");
    const noId = v3Of();
    delete noId.requestId;
    expect(refusal(noId)).toContain("requestId");
    const steppedId = v3Of();
    steppedId.requestId = "0x1";
    expect(refusal(steppedId)).toContain("requestId");
    const amount = v3Of();
    amount.details.currencyIn.amount = "10.5";
    expect(refusal(amount)).toContain("details.currencyIn.amount");
  });

  it("does not read a /quote/v2 answer as v3, nor the reverse", () => {
    expect(RelayQuoteV3Schema.safeParse(fixture(ETH_TO_SOL).response).success).toBe(false);
    expect(RelayQuoteSchema.safeParse(v3Fixture(ETH_TO_SOL).response).success).toBe(false);
  });
});
