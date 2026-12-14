import { describe, expect, it } from "vitest";
import { IrisClient, IrisError, type FetchLike } from "../../src/chains/cctp/iris.ts";

function fakeFetch(answers: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  const fetch: FetchLike = async (url) => {
    calls.push(url);
    const key = Object.keys(answers).find((k) => url.includes(k));
    if (!key) throw new Error(`unexpected request ${url}`);
    const { status, body } = answers[key]!;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return { ok: status < 400, status, json: async () => JSON.parse(text), text: async () => text };
  };
  return { fetch, calls };
}

describe("Circle's attestation service client", () => {
  it("reads the fee in basis points for a finality threshold (live answer shape, 2026-12-14)", async () => {
    const { fetch, calls } = fakeFetch({
      "/v2/burn/USDC/fees/0/5": {
        status: 200,
        body: [
          { finalityThreshold: 1000, minimumFee: 1 },
          { finalityThreshold: 2000, minimumFee: 0 },
        ],
      },
    });
    const iris = new IrisClient("mainnet", { fetch });
    expect(await iris.feeBps(0, 5, 1000)).toBe(1);
    expect(await iris.feeBps(0, 5, 2000)).toBe(0);
    expect(calls[0]).toBe("https://iris-api.circle.com/v2/burn/USDC/fees/0/5");
  });

  it("uses the sandbox host for test networks", async () => {
    const { fetch, calls } = fakeFetch({ "/v2/burn": { status: 200, body: [] } });
    await new IrisClient("testnet", { fetch }).feeBps(0, 5, 1000);
    expect(calls[0]).toContain("https://iris-api-sandbox.circle.com/");
  });

  it("says null for a route Circle doesn't list (a USDC fee query to BNB Smart Chain answers 400)", async () => {
    const { fetch } = fakeFetch({ "/fees/0/17": { status: 400, body: { error: "Invalid source/destination domain id" } } });
    expect(await new IrisClient("mainnet", { fetch }).feeBps(0, 17, 1000)).toBeNull();
  });

  it("fails loudly on a rate limit and on an answer it doesn't understand", async () => {
    const limited = fakeFetch({ "/fees": { status: 429, body: "slow down" } });
    await expect(new IrisClient("mainnet", { fetch: limited.fetch }).feeBps(0, 5, 1000)).rejects.toThrow(/rate limiting/);
    const odd = fakeFetch({ "/fees": { status: 200, body: { nope: true } } });
    await expect(new IrisClient("mainnet", { fetch: odd.fetch }).feeBps(0, 5, 1000)).rejects.toBeInstanceOf(IrisError);
  });

  it("treats an unknown burn and a pending attestation as pending, and a complete one as usable", async () => {
    const hash = `0x${"9".repeat(64)}`;
    const none = fakeFetch({ "/v2/messages/0": { status: 404, body: { error: "Message not found for provided parameters" } } });
    expect((await new IrisClient("mainnet", { fetch: none.fetch }).attestation(0, hash)).state).toBe("pending");

    const pending = fakeFetch({
      "/v2/messages/0": { status: 200, body: { messages: [{ message: "0x00", attestation: "PENDING", status: "pending_confirmations" }] } },
    });
    expect((await new IrisClient("mainnet", { fetch: pending.fetch }).attestation(0, hash)).state).toBe("pending");

    const done = fakeFetch({
      "/v2/messages/0": { status: 200, body: { messages: [{ message: "0xabcd", attestation: "0x1234", eventNonce: "9682", status: "complete" }] } },
    });
    const got = await new IrisClient("mainnet", { fetch: done.fetch }).attestation(0, hash);
    expect(got).toEqual({ state: "complete", message: "0xabcd", attestation: "0x1234", nonce: "9682" });
    expect(done.calls[0]).toContain(`transactionHash=${hash}`);
  });

  it("reports an unreachable service as an error, never as 'no attestation'", async () => {
    const fetch: FetchLike = async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    };
    await expect(new IrisClient("mainnet", { fetch }).attestation(0, "0x1")).rejects.toThrow(/unreachable/);
  });
});
