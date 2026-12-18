import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { RelayOrderError, chainOfProtocolId, relayOrderId } from "../../src/chains/relay/order.ts";
import { RelayQuoteSchema } from "../../src/chains/relay/schema.ts";
import { cloneQuote, loadFixtures, orderOf } from "./fixtures.ts";

describe("relayOrderId", () => {
  // The id the deposit carries is a hash of the whole order; if this port of the settlement SDK's getOrderId were wrong, no quote
  // would verify, and if it matched anything else, a forged order could pass.
  it.each(loadFixtures().map((f) => [f.name, f] as const))("recomputes the order id Relay quoted: %s", (_name, f) => {
    const quote = RelayQuoteSchema.parse(f.response);
    const v2 = quote.protocol?.v2;
    expect(v2).toBeDefined();
    expect(relayOrderId(v2!.orderData)).toBe(v2!.orderId);
  });

  it("changes with every field that decides who is paid, how much, or who is refunded", () => {
    const f = loadFixtures()[0]!;
    const base = relayOrderId(orderOf(cloneQuote(f)));
    const bend = (change: (o: ReturnType<typeof orderOf>) => void) => {
      const q = cloneQuote(f);
      change(orderOf(q));
      return relayOrderId(orderOf(q));
    };
    const other = "0x000000000000000000000000000000000000dEaD";
    expect(bend((o) => (o.output.payments[0]!.minimumAmount = String(BigInt(o.output.payments[0]!.minimumAmount) - 1n)))).not.toBe(base);
    expect(bend((o) => (o.output.payments[0]!.expectedAmount = String(BigInt(o.output.payments[0]!.expectedAmount) + 1n)))).not.toBe(base);
    expect(bend((o) => (o.output.deadline += 1))).not.toBe(base);
    expect(bend((o) => (o.inputs[0]!.payment.amount = String(BigInt(o.inputs[0]!.payment.amount) + 1n)))).not.toBe(base);
    expect(bend((o) => (o.inputs[0]!.refunds[0]!.recipient = other))).not.toBe(base);
    expect(bend((o) => (o.salt = "0x01"))).not.toBe(base);
    expect(bend((o) => (o.solver = other))).not.toBe(base);
    // Case of an EVM address is not part of it.
    expect(bend((o) => (o.inputs[0]!.refunds[0]!.recipient = o.inputs[0]!.refunds[0]!.recipient.toLowerCase()))).toBe(base);
  });

  it("does not hash what it cannot read: unknown chains, bad addresses, fees, output calls", () => {
    const f = loadFixtures()[0]!;
    const bend = (change: (o: ReturnType<typeof orderOf>) => void) => {
      const q = cloneQuote(f);
      change(orderOf(q));
      return () => relayOrderId(orderOf(q));
    };
    expect(bend((o) => (o.output.chainId = "base"))).toThrow(RelayOrderError);
    expect(bend((o) => (o.output.payments[0]!.recipient = "not an address"))).toThrow(RelayOrderError);
    expect(bend((o) => o.fees.push({ amount: "1" }))).toThrow(/fees/);
    expect(bend((o) => o.output.calls.push("0x00"))).toThrow(/calls/);
    expect(bend((o) => (o.solver = "F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe"))).toThrow(/solver/);
  });

  it("rejects a Solana address that is not a 32-byte base58 key", () => {
    const f = loadFixtures().find((x) => x.name.endsWith("to-solana-usdc-10"))!;
    const q = cloneQuote(f);
    orderOf(q).output.payments[0]!.recipient = "0OIl";
    expect(() => relayOrderId(orderOf(q))).toThrow(RelayOrderError);
  });

  it("names the three chains of this adapter by their protocol ids", () => {
    expect(chainOfProtocolId("ethereum")).toBe("ethereum");
    expect(chainOfProtocolId("bnb")).toBe("bsc");
    expect(chainOfProtocolId("solana")).toBe("solana");
    expect(chainOfProtocolId("base")).toBeNull();
  });
});

describe("deposit_token discriminator", () => {
  it("is the Anchor discriminator checks.ts pins: sha256('global:deposit_token')[0..8]", () => {
    const hash = sha256(new TextEncoder().encode("global:deposit_token"));
    expect(Buffer.from(hash.subarray(0, 8)).toString("hex")).toBe("0b9c60da27a3b413");
  });
});
