import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DiversifyApiError, ConfigError, createClient, isInsecureRemote, loadConfig, mapHttpError } from "../src/client.ts";
import { fakeApi } from "./helpers.ts";

describe("loadConfig", () => {
  it("requires DIVERSIFY_API_KEY and defaults the URL", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ DIVERSIFY_API_KEY: "  " })).toThrow(/DIVERSIFY_API_KEY/);
    expect(loadConfig({ DIVERSIFY_API_KEY: "k" })).toEqual({ baseUrl: "http://127.0.0.1:8787", apiKey: "k", deprecatedEnv: [] });
  });

  it("normalises the URL and rejects bad ones", () => {
    expect(loadConfig({ DIVERSIFY_API_KEY: "k", DIVERSIFY_URL: "https://diversify.example.com/base/" }).baseUrl).toBe("https://diversify.example.com/base");
    expect(() => loadConfig({ DIVERSIFY_API_KEY: "k", DIVERSIFY_URL: "not a url" })).toThrow(/valid URL/);
    expect(() => loadConfig({ DIVERSIFY_API_KEY: "k", DIVERSIFY_URL: "ftp://host" })).toThrow(/http/);
  });

  it("still reads the former ACCRUE_* names, with a deprecation line for each", () => {
    expect(loadConfig({ ACCRUE_API_KEY: "k", ACCRUE_URL: "http://10.0.0.2:8787" })).toEqual({
      baseUrl: "http://10.0.0.2:8787",
      apiKey: "k",
      deprecatedEnv: [
        "ACCRUE_URL is deprecated, use DIVERSIFY_URL (support ends in 0.4.0)",
        "ACCRUE_API_KEY is deprecated, use DIVERSIFY_API_KEY (support ends in 0.4.0)",
      ],
    });
    // The same value under both names is no conflict and no warning.
    expect(loadConfig({ DIVERSIFY_API_KEY: "k", ACCRUE_API_KEY: "k" }).deprecatedEnv).toEqual([]);
  });

  it("refuses two different values for one setting and never prints the key", () => {
    const run = () => loadConfig({ DIVERSIFY_API_KEY: "new-secret", ACCRUE_API_KEY: "old-secret", DIVERSIFY_URL: "http://a:1", ACCRUE_URL: "http://b:2" });
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/DIVERSIFY_URL="http:\/\/a:1" and ACCRUE_URL="http:\/\/b:2" differ/);
    expect(run).toThrow(/DIVERSIFY_API_KEY \(set\) and ACCRUE_API_KEY \(set\) differ/);
    try {
      run();
    } catch (error) {
      expect((error as Error).message).not.toMatch(/new-secret|old-secret/);
    }
  });

  it("flags plain http to non-local hosts", () => {
    expect(isInsecureRemote("http://127.0.0.1:8787")).toBe(false);
    expect(isInsecureRemote("http://localhost:8787")).toBe(false);
    expect(isInsecureRemote("https://diversify.example.com")).toBe(false);
    expect(isInsecureRemote("http://192.168.1.10:8787")).toBe(true);
  });
});

describe("mapHttpError", () => {
  it("shows the transactions a refusal asks to be checked", () => {
    const transactions = [{ chain: "ethereum", hash: "0x1", url: "https://etherscan.io/tx/0x1" }];
    const raw = JSON.stringify({ error: "wallet_unproven", message: "Given up.", nextAction: "Check each.", about: { transactions } });
    expect(mapHttpError(409, raw, null)).toMatchObject({
      code: "wallet_unproven",
      message: expect.stringMatching(/Given up\.\nhttps:\/\/etherscan\.io\/tx\/0x1$/),
      nextAction: "Check each.",
    });
  });

  const body = (message: string) => JSON.stringify({ error: "x", message });

  it.each([
    [401, "", "auth", /Authentication failed.*DIVERSIFY_API_KEY/],
    [403, body("scope read"), "forbidden", /Forbidden \(403\): scope read.*control/],
    [404, body("no such wallet"), "not_found", /Not found: no such wallet/],
    [400, body("bad amount"), "invalid", /Invalid request \(400\): bad amount/],
    [422, body("bad amount"), "invalid", /Invalid request \(422\)/],
    [429, "", "rate_limited", /Rate limited/],
    [500, body("boom"), "server", /server error \(500\): boom/],
    [503, "<html>Service Unavailable</html>", "server", /server error \(503\): <html>Service Unavailable<\/html>/],
    [409, body("already running"), "rejected", /rejected \(409\): already running/],
  ] as const)("maps HTTP %i to %s", (status, raw, kind, message) => {
    const error = mapHttpError(status, raw, null);
    expect(error).toBeInstanceOf(DiversifyApiError);
    expect(error.kind).toBe(kind);
    expect(error.status).toBe(status);
    expect(error.message).toMatch(message);
  });

  it("includes Retry-After and never echoes the key", () => {
    expect(mapHttpError(429, "", "12").message).toContain("Retry after 12 s");
    expect(mapHttpError(401, JSON.stringify({ error: "unauthorized", message: "bad key sk_live_secret" }), null).message).not.toContain("sk_live_secret");
  });
});

describe("createClient", () => {
  it("sends the bearer key, JSON accept header and query parameters, skipping undefined ones", async () => {
    const { api, calls } = fakeApi({ "GET /api/things": { body: [1, 2] } });
    const out = await api.get("/api/things", z.array(z.number()), { query: { a: "x y", b: 2, c: undefined, d: false } });

    expect(out).toEqual([1, 2]);
    expect(calls[0]?.query).toEqual({ a: "x y", b: "2", d: "false" });
    expect(calls[0]?.headers).toMatchObject({ authorization: "Bearer test-key", accept: "application/json" });
    expect(calls[0]?.headers["content-type"]).toBeUndefined();
  });

  it("sends a JSON object body on mutations, even when there is none", async () => {
    const { api, calls } = fakeApi({ "POST /api/a": { body: {} }, "PATCH /api/b": { body: {} } });
    await api.post("/api/a", undefined, z.unknown());
    await api.patch("/api/b", { enabled: true }, z.unknown());

    expect(calls[0]).toMatchObject({ method: "POST", body: {}, headers: { "content-type": "application/json" } });
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { enabled: true } });
  });

  it("maps HTTP errors from the server body", async () => {
    const { api } = fakeApi({ "GET /api/x": { status: 404, body: { error: "not_found", message: "Wallet w9 does not exist" } } });
    await expect(api.get("/api/x", z.unknown())).rejects.toMatchObject({ kind: "not_found", status: 404, message: "Not found: Wallet w9 does not exist" });
  });

  it("maps connection failures to a network error that names the URL but not the key", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 127.0.0.1:8787") });
    });
    const api = createClient({ baseUrl: "http://127.0.0.1:8787", apiKey: "super-secret" }, fetchMock as unknown as typeof fetch);
    const error = await api.get("/api/overview", z.unknown()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DiversifyApiError);
    expect((error as DiversifyApiError).kind).toBe("network");
    expect((error as DiversifyApiError).message).toContain("ECONNREFUSED");
    expect((error as DiversifyApiError).message).toContain("http://127.0.0.1:8787");
    expect((error as DiversifyApiError).message).not.toContain("super-secret");
  });

  it("maps timeouts", async () => {
    const fetchMock = vi.fn(async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const api = createClient({ baseUrl: "http://x.test", apiKey: "k", timeoutMs: 3000 }, fetchMock as unknown as typeof fetch);
    await expect(api.get("/api/overview", z.unknown())).rejects.toMatchObject({ kind: "timeout", message: expect.stringContaining("within 3 s") });
  });

  it("reports non-JSON success responses and schema mismatches as protocol errors", async () => {
    const html = fakeApi({ "GET /api/a": { raw: "<html>proxy login</html>" } });
    await expect(html.api.get("/api/a", z.unknown())).rejects.toMatchObject({ kind: "protocol", message: expect.stringContaining("non-JSON") });

    const wrong = fakeApi({ "GET /api/b": { body: { items: [] } } });
    await expect(wrong.api.get("/api/b", z.array(z.string()))).rejects.toMatchObject({
      kind: "protocol",
      message: expect.stringContaining("unexpected response"),
    });
  });

  it("refuses redirects so the key cannot be forwarded", async () => {
    const recorder = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response("1"));
    await createClient({ baseUrl: "http://x.test", apiKey: "k" }, recorder as unknown as typeof fetch).get("/a", z.number());
    expect(recorder.mock.calls[0]?.[1]?.redirect).toBe("error");
  });
});

describe("structured errors", () => {
  it("say the category, and when to retry after a rate limit", async () => {
    const { errorCategory } = await import("../src/toolkit.ts");
    const { mapHttpError } = await import("../src/client.ts");
    expect(errorCategory("invalid_arguments", null)).toBe("validation");
    expect(errorCategory("forbidden", 403)).toBe("permission");
    expect(errorCategory("rejected", 409)).toBe("state");
    expect(errorCategory("server", 503)).toBe("infrastructure");
    const limited = mapHttpError(429, JSON.stringify({ error: "rate_limited", message: "slow down" }), "30");
    expect(limited.retryable).toBe(true);
    expect(Date.parse(limited.nextRetryAt!) - Date.now()).toBeGreaterThan(25_000);
  });
});
