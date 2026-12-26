import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let app: App | null = null;
let server: FastifyInstance | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-headers-"));
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>diversify</title><script>/* boot */</script>");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  app?.stop();
  app = null;
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

async function boot(auth: "wallet" | "none"): Promise<FastifyInstance> {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: auth, DIVERSIFY_WEB_DIR: join(dir, "web") }));
  server = await buildServer(app);
  return server;
}

const hardened = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "frame-ancestors 'none'",
};

describe("security headers", () => {
  it("are on API answers, the web app, 401s and rejected hosts alike", async () => {
    const s = await boot("wallet");
    const answers = await Promise.all([
      s.inject({ method: "GET", url: "/api/health" }),
      s.inject({ method: "GET", url: "/" }),
      s.inject({ method: "GET", url: "/some/client/route" }), // SPA fallback
      s.inject({ method: "GET", url: "/api/wallets" }), // 401
      s.inject({ method: "GET", url: "/api/health", headers: { host: "evil.example" } }), // 421
    ]);
    expect(answers.map((r) => r.statusCode)).toEqual([200, 200, 200, 401, 421]);
    for (const res of answers) expect(res.headers).toMatchObject(hardened);
  });

  it("leave script-src alone: the web app's index.html has an inline boot script", async () => {
    const s = await boot("wallet");
    const csp = String((await s.inject({ method: "GET", url: "/" })).headers["content-security-policy"]);
    expect(csp).not.toMatch(/script-src|default-src/);
  });

  it("the build's files are kept by the browser and sent compressed; the page itself is asked about each time", async () => {
    mkdirSync(join(dir, "web", "assets"));
    writeFileSync(join(dir, "web", "assets", "index-abc.js"), "plain");
    writeFileSync(join(dir, "web", "assets", "index-abc.js.br"), "brotli");
    writeFileSync(join(dir, "web", "assets", "index-abc.js.gz"), "gzip");
    writeFileSync(join(dir, "web", "assets", "bare-abc.js"), "bare");
    const s = await boot("wallet");
    const get = (url: string, encoding?: string) => s.inject({ method: "GET", url, headers: encoding ? { "accept-encoding": encoding } : {} });
    const forever = "public, max-age=31536000, immutable";

    const br = await get("/assets/index-abc.js", "gzip, deflate, br");
    expect(br.body).toBe("brotli");
    expect(br.headers).toMatchObject({ "content-encoding": "br", "cache-control": forever, "content-type": expect.stringContaining("javascript") });
    expect(br.headers.vary).toMatch(/accept-encoding/i);
    expect(await get("/assets/index-abc.js", "gzip")).toMatchObject({ body: "gzip", headers: { "content-encoding": "gzip" } });
    const plain = await get("/assets/index-abc.js");
    expect(plain.body).toBe("plain");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect((await get("/assets/bare-abc.js", "br")).body).toBe("bare"); // a build without the compressed copies

    for (const url of ["/", "/some/client/route"]) expect((await get(url, "br")).headers["cache-control"]).toBe("public, max-age=0");
    expect((await get("/assets/gone-abc.js")).statusCode).toBe(404); // a script of a former build is not the page
  });

  it("a long API answer is packed for a client that takes gzip, and is the same answer; a short one goes out as it is", async () => {
    const s = await boot("none");
    for (let i = 0; i < 60; i++)
      app!.store.upsertTokenSeed({
        chain: "mock",
        address: `packed-${i}`,
        symbol: `P${i}`,
        name: "Packed",
        decimals: 6,
        logoUrl: null,
        source: "test",
        verified: true,
        tags: [],
      });
    const get = (url: string, encoding?: string) => s.inject({ method: "GET", url, headers: encoding ? { "accept-encoding": encoding } : {} });
    const plain = await get("/api/tokens?limit=50");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers.vary).toBe("accept-encoding");
    const packed = await get("/api/tokens?limit=50", "gzip, deflate, br");
    expect(packed.headers).toMatchObject({ ...hardened, "content-encoding": "gzip", "content-type": plain.headers["content-type"] });
    expect(Number(packed.headers["content-length"])).toBe(packed.rawPayload.length);
    expect(packed.rawPayload.length).toBeLessThan(plain.rawPayload.length / 3);
    expect(gunzipSync(packed.rawPayload).toString()).toBe(plain.body);
    expect((await get("/api/health", "gzip")).headers["content-encoding"]).toBeUndefined();
  });

  it("keep an icon route's own stricter policy", async () => {
    mkdirSync(join(dir, "icons"));
    writeFileSync(join(dir, "icons", "mock_native.bin"), Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"));
    writeFileSync(
      join(dir, "icons", "mock_native.bin.json"),
      JSON.stringify({ url: "https://cdn.test/mock.png", source: "uniswap", refreshAfter: Date.now() + 3_600_000 }),
    );
    const s = await boot("none");

    const res = await s.inject({ method: "GET", url: "/api/icons/mock/native" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(res.headers).toMatchObject({ "x-frame-options": "DENY", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
  });

  it("keep the icon route behind the sign-in like the rest of the API", async () => {
    const s = await boot("wallet");

    const res = await s.inject({ method: "GET", url: "/api/icons/mock/native" });
    expect(res.statusCode).toBe(401);
    expect(res.headers).toMatchObject(hardened);
  });
});
