import { afterEach, describe, expect, it, vi } from "vitest";
import { verifyRelayQuote } from "../../src/chains/relay/checks.ts";
import { DEFAULT_SLIPPAGE_BPS, type FetchLike, RELAY_API_URL, RelayClient, type RelayClientOptions, RelayError } from "../../src/chains/relay/client.ts";
import { expectedFor, fixture, loadFixtures, moveOf, v3Fixture } from "./fixtures.ts";
import { RelayQuoteSchema } from "../../src/chains/relay/schema.ts";

const ETH_TO_SOL = "ethereum-usdc-to-solana-usdc-10";
const SOL_TO_BSC = "solana-usdc-to-bsc-usdt-10";
const REQUEST_ID = `0x${"ab".repeat(32)}`;

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
  at: number;
}

type Reply = Response | (() => Response | Promise<Response>) | Error;

/** A client on a fake clock (sleeping advances it) and a scripted fetch. */
function harness(options: RelayClientOptions = {}, replies: Reply[] = []) {
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const calls: Call[] = [];
  const queue = [...replies];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method ?? "GET", headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : null, at: clock });
    const next = queue.shift();
    if (next === undefined) throw new Error("the test scripted no reply for this call");
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next;
  };
  const client = new RelayClient({
    fetch,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    ...options,
  });
  return { client, calls, sleeps, queue, now: () => clock };
}

const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
const quoteReply = (name = ETH_TO_SOL, headers: Record<string, string> = {}) => json(fixture(name).response, { headers });
/** What /quote/v3 answers (derived from the recording, not recorded: test/fixtures/relay-v3/README.md). */
const quoteReplyV3 = (name = ETH_TO_SOL) => json(v3Fixture(name).response);

describe("RelayClient.quote", () => {
  it.each(loadFixtures().map((f) => [f.name, f] as const))("asks exactly what was recorded, and keeps only what it reads: %s", async (_name, f) => {
    const h = harness({}, [quoteReply(f.name, { sunset: "Tue, 23 Feb 2027 00:00:00 GMT", deprecation: "@1795564800" })]);
    const result = await h.client.quote(moveOf(f));
    const [call] = h.calls;
    expect(call?.url).toBe(`${RELAY_API_URL}/quote/v2`);
    expect(call?.method).toBe("POST");
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.headers.has("x-api-key")).toBe(false);
    expect(JSON.parse(call?.body ?? "null")).toEqual(f.request);
    expect(result.quote.requestId).toBe((f.response as { requestId: string }).requestId);
    expect(result.sunset).toBe("Tue, 23 Feb 2027 00:00:00 GMT");
    expect(result.receivedAtMs).toBe(h.now());
    // Only the fields the adapter uses survive the parse.
    expect(Object.keys(result.quote).sort()).toEqual(["details", "fees", "protocol", "requestId", "steps"]);
    expect(Object.keys(result.quote.details).sort()).toEqual(["currencyIn", "currencyOut", "recipient", "sender"]);
    expect(JSON.stringify(result.quote)).not.toContain("logoURI");
  });

  it("feeds the verification: the recorded quotes pass through client and checks together", async () => {
    for (const name of [ETH_TO_SOL, SOL_TO_BSC]) {
      const f = fixture(name);
      const h = harness({}, [quoteReply(name)]);
      const { quote } = await h.client.quote(moveOf(f));
      const verdict = await verifyRelayQuote(quote, expectedFor(f));
      expect(verdict.ok, verdict.ok ? "" : verdict.reason).toBe(true);
    }
  });

  it("asks for a tight slippage by default, so the order's floor stays near the quote", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply(), quoteReply()]);
    await h.client.quote(moveOf(f));
    await h.client.quote(moveOf(f), { slippageBps: 50 });
    expect(JSON.parse(h.calls[0]!.body!).slippageTolerance).toBe(String(DEFAULT_SLIPPAGE_BPS));
    expect(JSON.parse(h.calls[1]!.body!).slippageTolerance).toBe("50");
  });

  it("refuses to ask for what makes no sense", async () => {
    const h = harness();
    const move = moveOf(fixture(ETH_TO_SOL));
    await expect(h.client.quote({ ...move, amount: 0n })).rejects.toThrow(RangeError);
    await expect(h.client.quote(move, { slippageBps: -1 })).rejects.toThrow(RangeError);
    await expect(h.client.quote(move, { slippageBps: 1.5 })).rejects.toThrow(RangeError);
    await expect(h.client.quote(move, { slippageBps: 10_001 })).rejects.toThrow(RangeError);
    await expect(h.client.quote({ ...move, destChain: "base" as never })).rejects.toThrow(RangeError);
    expect(h.calls).toHaveLength(0);
  });

  it("sends the key, when there is one, only as x-api-key, and never repeats it in an error", async () => {
    const key = "k-secret-0123456789";
    const f = fixture(ETH_TO_SOL);
    const h = harness({ apiKey: key }, [
      quoteReplyV3(),
      json({ message: "Unauthorized", errorCode: "UNAUTHORIZED_QUOTE" }, { status: 401 }),
      json({ status: "waiting" }),
    ]);
    await h.client.quote(moveOf(f));
    expect(h.calls[0]?.headers.get("x-api-key")).toBe(key);
    expect(h.calls[0]?.body).not.toContain(key);
    expect(h.calls[0]?.url).not.toContain(key);
    const err = await h.client.quote(moveOf(f)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RelayError);
    expect(JSON.stringify([(err as Error).message, (err as Error).stack?.split("\n")[0]])).not.toContain(key);
    await h.client.status(REQUEST_ID);
    expect(h.calls[2]?.headers.get("x-api-key")).toBe(key);
  });
});

describe("RelayClient.quote with a key: /quote/v3", () => {
  const KEY = "k-secret-0123456789";

  it.each(loadFixtures().map((f) => [f.name, f] as const))(
    "asks /quote/v3 with the key and reads the answer as the quote the recording reads as: %s",
    async (name, f) => {
      const h = harness({ apiKey: KEY }, [quoteReplyV3(name)]);
      const result = await h.client.quote(moveOf(f));
      const [call] = h.calls;
      expect(call?.url).toBe(`${RELAY_API_URL}/quote/v3`);
      expect(call?.method).toBe("POST");
      expect(call?.headers.get("x-api-key")).toBe(KEY);
      expect(call?.headers.get("content-type")).toBe("application/json");
      // The recorded request, plus the flag that has Relay return the settlement order the checks bind the deposit to; nothing v3 would refuse.
      expect(JSON.parse(call?.body ?? "null")).toEqual({ ...f.request, includeProtocolData: true });
      expect(call?.body).not.toContain(KEY);
      expect(result.api).toBe("v3");
      expect(result.sunset).toBeNull();
      expect(result.receivedAtMs).toBe(h.now());
      expect(result.quote).toEqual(RelayQuoteSchema.parse(f.response));
    },
  );

  it("feeds the verification just as a v2 answer does", async () => {
    for (const name of [ETH_TO_SOL, SOL_TO_BSC]) {
      const f = fixture(name);
      const h = harness({ apiKey: KEY }, [quoteReplyV3(name)]);
      const { quote } = await h.client.quote(moveOf(f));
      const verdict = await verifyRelayQuote(quote, expectedFor(f));
      expect(verdict.ok, verdict.ok ? "" : verdict.reason).toBe(true);
    }
  });

  it("asks /quote/v2, keyless and without the v3 flag, when there is no key", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply()]);
    const result = await h.client.quote(moveOf(f));
    expect(h.calls[0]?.url).toBe(`${RELAY_API_URL}/quote/v2`);
    expect(h.calls[0]?.headers.has("x-api-key")).toBe(false);
    expect(JSON.parse(h.calls[0]?.body ?? "null")).toEqual(f.request);
    expect(result.api).toBe("v2");
  });

  it("asks /quote/v2 again for an empty key, which is no key", async () => {
    const h = harness({ apiKey: "" }, [quoteReply()]);
    await h.client.quote(moveOf(fixture(ETH_TO_SOL)));
    expect(h.calls[0]?.url).toBe(`${RELAY_API_URL}/quote/v2`);
  });

  it("says plainly that the key is refused, once, without the key and without retrying", async () => {
    const h = harness({ apiKey: KEY, quoteMinIntervalMs: 0 }, [
      json({ message: "Invalid API key", errorCode: "UNAUTHORIZED_QUOTE" }, { status: 401 }),
      quoteReplyV3(),
    ]);
    const err = (await h.client.quote(moveOf(fixture(ETH_TO_SOL))).catch((e: unknown) => e)) as RelayError;
    expect(err).toBeInstanceOf(RelayError);
    expect(err).toMatchObject({ kind: "http", status: 401, errorCode: "UNAUTHORIZED_QUOTE" });
    expect(err.message).toBe("Relay refused the API key (401 UNAUTHORIZED_QUOTE): check the Relay key in Settings › Networks & keys");
    expect(JSON.stringify([err.message, err.stack?.split("\n")[0]])).not.toContain(KEY);
    expect(h.calls).toHaveLength(1);
    expect(h.queue).toHaveLength(1);
  });

  it("says that a key is needed when v2 asks for one", async () => {
    const h = harness({ quoteMinIntervalMs: 0 }, [json({ message: "Unauthorized", errorCode: "UNAUTHORIZED_QUOTE" }, { status: 401 })]);
    const err = (await h.client.quote(moveOf(fixture(ETH_TO_SOL))).catch((e: unknown) => e)) as RelayError;
    expect(err).toMatchObject({ kind: "http", status: 401 });
    expect(err.message).toBe("Relay needs an API key for quote requests (401 UNAUTHORIZED_QUOTE): add one in Settings › Networks & keys");
  });

  it("refuses a v3 answer it does not understand, and names why", async () => {
    const f = fixture(ETH_TO_SOL);
    const unknownStep = structuredClone(v3Fixture(ETH_TO_SOL).response) as { steps: { id: string }[] };
    unknownStep.steps[1]!.id = "swap";
    const v2Shape = fixture(ETH_TO_SOL).response;
    const h = harness({ apiKey: KEY, quoteMinIntervalMs: 0 }, [json(unknownStep), json(v2Shape)]);
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid", message: expect.stringContaining("steps.1.id") });
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("/quote/v3 quote is not one this adapter accepts"),
    });
  });

  it("backs off on a 429 from v3 as from v2", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ apiKey: KEY, quoteMinIntervalMs: 0 }, [
      json({ message: "Too many requests", errorCode: "RATE_LIMITED" }, { status: 429, headers: { "retry-after": "3" } }),
      quoteReplyV3(),
    ]);
    await expect(h.client.quote(moveOf(f))).resolves.toMatchObject({ api: "v3" });
    expect(h.sleeps).toEqual([3_000]);
  });
});

describe("request spacing", () => {
  it("starts quotes 20 s apart without a key", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply(), quoteReply(), quoteReply()]);
    await h.client.quote(moveOf(f));
    expect(h.sleeps).toEqual([]);
    await h.client.quote(moveOf(f));
    await h.client.quote(moveOf(f));
    expect(h.sleeps).toEqual([20_000, 20_000]);
    expect(h.calls.map((c) => c.at - h.calls[0]!.at)).toEqual([0, 20_000, 40_000]);
  });

  it("is faster with a key, and configurable", async () => {
    const f = fixture(ETH_TO_SOL);
    const keyed = harness({ apiKey: "k" }, [quoteReplyV3(), quoteReplyV3()]);
    await keyed.client.quote(moveOf(f));
    await keyed.client.quote(moveOf(f));
    expect(keyed.sleeps).toEqual([1_300]);
    const custom = harness({ quoteMinIntervalMs: 7_000 }, [quoteReply(), quoteReply()]);
    await custom.client.quote(moveOf(f));
    await custom.client.quote(moveOf(f));
    expect(custom.sleeps).toEqual([7_000]);
    const none = harness({ quoteMinIntervalMs: 0 }, [quoteReply(), quoteReply()]);
    await none.client.quote(moveOf(f));
    await none.client.quote(moveOf(f));
    expect(none.sleeps).toEqual([]);
  });

  it("takes a new key at once with the spacing that goes with it, and gives it up again, without being rebuilt", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply(), quoteReplyV3(), quoteReply()]);
    await h.client.quote(moveOf(f));
    h.client.setApiKey("k-later-0123456789");
    await h.client.quote(moveOf(f));
    h.client.setApiKey(undefined);
    await h.client.quote(moveOf(f));
    expect(h.calls.map((c) => c.headers.get("x-api-key"))).toEqual([null, "k-later-0123456789", null]);
    // The endpoint follows the key: v3 while there is one, v2 again once it is given up.
    expect(h.calls.map((c) => c.url)).toEqual([`${RELAY_API_URL}/quote/v2`, `${RELAY_API_URL}/quote/v3`, `${RELAY_API_URL}/quote/v2`]);
    expect(h.sleeps).toEqual([1_300, 20_000]);
  });

  it("keeps an interval the caller fixed when the key changes", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 7_000 }, [quoteReply(), quoteReplyV3()]);
    await h.client.quote(moveOf(f));
    h.client.setApiKey("k");
    await h.client.quote(moveOf(f));
    expect(h.sleeps).toEqual([7_000]);
  });

  it("queues callers that ask at the same time, one after another", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply(), quoteReply(), quoteReply()]);
    await Promise.all([h.client.quote(moveOf(f)), h.client.quote(moveOf(f)), h.client.quote(moveOf(f))]);
    expect(h.calls.map((c) => c.at - h.calls[0]!.at)).toEqual([0, 20_000, 40_000]);
  });

  it("does not make a status read wait behind quotes, and spaces status reads on their own", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({}, [quoteReply(), json({ status: "waiting" }), json({ status: "pending" })]);
    await h.client.quote(moveOf(f));
    await h.client.status(REQUEST_ID);
    expect(h.sleeps).toEqual([]);
    await h.client.status(REQUEST_ID);
    expect(h.sleeps).toEqual([500]);
  });

  it("is not blocked for good by a call that failed", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 1_000 }, [new TypeError("fetch failed"), quoteReply()]);
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "network" });
    await expect(h.client.quote(moveOf(f))).resolves.toBeDefined();
    expect(h.sleeps).toEqual([1_000]);
  });
});

describe("429 backoff", () => {
  const limited = (headers: Record<string, string> = {}) => json({ message: "Too many requests", errorCode: "RATE_LIMITED" }, { status: 429, headers });

  it("waits what Relay says (Retry-After, seconds) and tries again", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 0 }, [limited({ "retry-after": "7" }), quoteReply()]);
    const result = await h.client.quote(moveOf(f));
    expect(result.quote.requestId).toBeDefined();
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps).toEqual([7_000]);
  });

  it("doubles its own pause when Relay names none, 5 s then 10 s then 20 s", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 0 }, [limited(), limited(), limited(), quoteReply()]);
    await h.client.quote(moveOf(f));
    expect(h.calls).toHaveLength(4);
    expect(h.sleeps).toEqual([5_000, 10_000, 20_000]);
  });

  it("gives up after its retries, with the reason and Relay's code, and does not spin", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 0, maxRetries: 2 }, [limited(), limited(), limited(), quoteReply()]);
    const err = await h.client.quote(moveOf(f)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RelayError);
    expect(err).toMatchObject({ kind: "rate_limited", status: 429, errorCode: "RATE_LIMITED" });
    expect(h.calls).toHaveLength(3);
    expect(h.sleeps).toEqual([5_000, 10_000]);
    expect(h.queue).toHaveLength(1);
  });

  it("caps a long Retry-After, ignores one it cannot read, and keeps the spacing between attempts", async () => {
    const f = fixture(ETH_TO_SOL);
    const long = harness({ quoteMinIntervalMs: 0 }, [limited({ "retry-after": "99999" }), quoteReply()]);
    await long.client.quote(moveOf(f));
    expect(long.sleeps).toEqual([120_000]);
    const date = harness({ quoteMinIntervalMs: 0 }, [limited({ "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }), quoteReply()]);
    await date.client.quote(moveOf(f));
    expect(date.sleeps).toEqual([5_000]);
    const spaced = harness({}, [limited(), quoteReply()]);
    await spaced.client.quote(moveOf(f));
    expect(spaced.calls[1]!.at - spaced.calls[0]!.at).toBeGreaterThanOrEqual(20_000);
  });

  it("backs off for status reads too", async () => {
    const h = harness({ statusMinIntervalMs: 0 }, [limited({ "retry-after": "2" }), json({ status: "success" })]);
    await expect(h.client.status(REQUEST_ID)).resolves.toMatchObject({ status: "success" });
    expect(h.sleeps).toEqual([2_000]);
  });
});

describe("errors", () => {
  it("reports an HTTP error with Relay's code and a cleaned message, and does not retry it", async () => {
    const f = fixture(ETH_TO_SOL);
    const body = { message: "Amount too low\n\u0007\u001b[31mred", errorCode: "AMOUNT_TOO_LOW", requestId: "0x1" };
    const h = harness({ quoteMinIntervalMs: 0 }, [json(body, { status: 400 })]);
    const err = (await h.client.quote(moveOf(f)).catch((e: unknown) => e)) as RelayError;
    expect(err).toBeInstanceOf(RelayError);
    expect(err).toMatchObject({ kind: "http", status: 400, errorCode: "AMOUNT_TOO_LOW" });
    expect(err.message).toContain("Amount too low");
    expect(err.message).not.toMatch(/[\u0000-\u001f]/);
    expect(h.calls).toHaveLength(1);
  });

  // Relay fills on paper before it quotes. Read on 2026-12-24 (docs/research/2026-12-24-bridge-routes.md): 27 quotes that would pay USDC
  // to an address its issuer blocks were answered 400 with this code and message.
  it("says what a payout Relay could not make on the destination means, in words the owner can act on", async () => {
    const body = { message: "Blacklistable: account is blacklisted", errorCode: "DESTINATION_TX_FAILED" };
    const h = harness({ quoteMinIntervalMs: 0 }, [json(body, { status: 400 })]);
    const err = (await h.client.quote(moveOf(fixture(ETH_TO_SOL))).catch((e: unknown) => e)) as RelayError;
    expect(err).toMatchObject({ kind: "http", status: 400, errorCode: "DESTINATION_TX_FAILED" });
    expect(err.message).toBe(
      "Relay could not pay the receiving wallet when it tried the transfer (Blacklistable: account is blacklisted): the coin or the chain refuses that payment. Nothing was sent",
    );
    expect(h.calls).toHaveLength(1);
  });

  it("reports an error page that is not JSON by its status", async () => {
    const h = harness({ quoteMinIntervalMs: 0 }, [new Response("<html>Bad gateway</html>", { status: 502 })]);
    const err = (await h.client.quote(moveOf(fixture(ETH_TO_SOL))).catch((e: unknown) => e)) as RelayError;
    expect(err).toMatchObject({ kind: "http", status: 502, errorCode: null });
    expect(err.message).not.toContain("html");
  });

  it("reports a failed connection", async () => {
    const f = fixture(ETH_TO_SOL);
    const down = harness({}, [new TypeError("fetch failed")]);
    await expect(down.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "network", status: null });
  });

  it("passes the client's deadline to fetch as an abort signal", async () => {
    let seen: AbortSignal | null | undefined;
    const client = new RelayClient({
      timeoutMs: 10,
      fetch: (_url, init) => {
        seen = init.signal;
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        });
      },
    });
    await expect(client.status(REQUEST_ID)).rejects.toMatchObject({ kind: "timeout" });
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(true);
  });

  it("refuses an answer that is not JSON, not the documented shape, or too big", async () => {
    const f = fixture(ETH_TO_SOL);
    const h = harness({ quoteMinIntervalMs: 0 }, [
      new Response("not json", { status: 200 }),
      json({ requestId: "0x1" }),
      json({ ...(f.response as object), steps: "swap" }),
      new Response("x".repeat(1_000_001), { status: 200 }),
    ]);
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid", message: expect.stringContaining("not JSON") });
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid", message: expect.stringContaining("documented shape") });
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid" });
    await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid", message: expect.stringContaining("larger than") });
  });

  it("reads each field it uses strictly: an amount that is not a whole number of base units is refused at the door", async () => {
    const f = fixture(ETH_TO_SOL);
    for (const bend of [
      (q: { details: { currencyIn: { amount: string } } }) => (q.details.currencyIn.amount = "10.5"),
      (q: { details: { currencyIn: { amount: string } } }) => (q.details.currencyIn.amount = "-1"),
      (q: { details: { currencyIn: { amount: string } } }) => (q.details.currencyIn.amount = "1e7"),
    ]) {
      const copy = structuredClone(f.response) as { details: { currencyIn: { amount: string } } };
      bend(copy);
      const h = harness({ quoteMinIntervalMs: 0 }, [json(copy)]);
      await expect(h.client.quote(moveOf(f))).rejects.toMatchObject({ kind: "invalid" });
    }
  });
});

describe("defaults", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the platform's fetch and real timers when none are injected", async () => {
    const f = fixture(ETH_TO_SOL);
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      seen.push(url);
      return quoteReply();
    });
    const client = new RelayClient({ quoteMinIntervalMs: 20 });
    const started = Date.now();
    await client.quote(moveOf(f));
    await client.quote(moveOf(f));
    expect(seen).toEqual([`${RELAY_API_URL}/quote/v2`, `${RELAY_API_URL}/quote/v2`]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });

  it("takes another base URL, with or without a trailing slash", async () => {
    const h = harness({ baseUrl: "https://relay.example.test/" }, [json({ status: "waiting" })]);
    await h.client.status(REQUEST_ID);
    expect(h.calls[0]?.url).toBe(`https://relay.example.test/intents/status/v3?requestId=${REQUEST_ID}`);
  });

  it("reports an answer whose body cannot be read", async () => {
    const broken = (error: Error) => new Response(new ReadableStream({ start: (c) => c.error(error) }), { status: 200 });
    const h = harness({ statusMinIntervalMs: 0 }, [
      broken(new Error("socket hang up")),
      broken(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
    ]);
    await expect(h.client.status(REQUEST_ID)).rejects.toMatchObject({ kind: "network" });
    await expect(h.client.status(REQUEST_ID)).rejects.toMatchObject({ kind: "timeout" });
  });
});

describe("RelayClient.status", () => {
  it("asks /intents/status/v3 for the request id, without a key, and reads the words it knows", async () => {
    const h = harness({}, [json({ status: "success", inTxHashes: ["0xaa"], txHashes: ["0xbb"], updatedAt: 1, originChainId: 1 })]);
    const status = await h.client.status(REQUEST_ID);
    expect(h.calls[0]?.url).toBe(`${RELAY_API_URL}/intents/status/v3?requestId=${REQUEST_ID}`);
    expect(h.calls[0]?.method).toBe("GET");
    expect(h.calls[0]?.headers.has("x-api-key")).toBe(false);
    expect(status).toEqual({ status: "success", inTxHashes: ["0xaa"], txHashes: ["0xbb"], failReason: null, refundFailReason: null });
  });

  it.each(["waiting", "depositing", "pending", "submitted", "success", "failure", "refund"])("passes %s through", async (word) => {
    const h = harness({}, [json({ status: word })]);
    await expect(h.client.status(REQUEST_ID)).resolves.toMatchObject({ status: word });
  });

  it("reads a status word it does not know as unknown, and cleans the reasons", async () => {
    const h = harness({ statusMinIntervalMs: 0 }, [
      json({ status: "teleported" }),
      json({ status: "failure", failReason: "SLIPPAGE\n\u001b[0m", refundFailReason: "MANUAL_ACTION_REQUIRED" }),
    ]);
    await expect(h.client.status(REQUEST_ID)).resolves.toMatchObject({ status: "unknown" });
    const failed = await h.client.status(REQUEST_ID);
    expect(failed).toMatchObject({ status: "failure", refundFailReason: "MANUAL_ACTION_REQUIRED" });
    expect(failed.failReason).not.toMatch(/[\u0000-\u001f]/);
  });

  it("reads Relay's N/A as no reason, and the status v3 adds (submitted) as a status", async () => {
    const h = harness({ statusMinIntervalMs: 0 }, [json({ status: "submitted", failReason: "N/A", refundFailReason: null })]);
    await expect(h.client.status(REQUEST_ID)).resolves.toEqual({ status: "submitted", failReason: null, refundFailReason: null });
  });

  it("only takes a request id that is 0x and 64 hex digits, so nothing else reaches the URL", async () => {
    const h = harness();
    for (const bad of ["", "0x12", `${REQUEST_ID}&x=1`, `${REQUEST_ID}/../chains`, REQUEST_ID.slice(2), `0x${"zz".repeat(32)}`]) {
      await expect(h.client.status(bad)).rejects.toThrow(RangeError);
    }
    expect(h.calls).toHaveLength(0);
  });

  it("refuses a status without a status", async () => {
    const h = harness({}, [json({ updatedAt: 1 })]);
    await expect(h.client.status(REQUEST_ID)).rejects.toMatchObject({ kind: "invalid" });
  });
});
