import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressBookEntry } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

const PASSWORD = "correct horse battery staple";
const DEST = "0x1111111111111111111111111111111111111111";

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-book-icons-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

const dataUrl = (type: string, bytes: number[] | Buffer) => `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0x20, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20];
const glyph = { kind: "glyph", glyph: "snowflake", tone: "teal" } as const;

async function add(icon?: unknown): Promise<{ status: number; body: AddressBookEntry & { error?: string } }> {
  return call("POST", "/api/address-book", { chain: "mock", address: DEST, label: "Cold wallet", password: PASSWORD, ...(icon ? { icon } : {}) });
}

function apiKey(scope: "read" | "control" | "admin"): Record<string, string> {
  const secret = `acr_${scope}_key`;
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(scope, scope, scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
}

describe("address-book icons", () => {
  it("entries without an icon read as before", async () => {
    const created = await add();
    expect(created.status).toBe(200);
    expect(created.body.icon).toBeUndefined();
    expect((await call<AddressBookEntry[]>("GET", "/api/address-book")).body[0]).not.toHaveProperty("icon");
  });

  it("keeps a preset glyph given when the address is added", async () => {
    const created = await add(glyph);
    expect(created.status).toBe(200);
    expect(created.body.icon).toEqual(glyph);
    expect((await call<AddressBookEntry[]>("GET", "/api/address-book")).body[0]!.icon).toEqual(glyph);
  });

  it("refuses an icon outside the presets", async () => {
    expect((await add({ kind: "glyph", glyph: "skull", tone: "teal" })).status).toBe(400);
    expect((await add({ kind: "glyph", glyph: "star", tone: "pink" })).status).toBe(400);
  });

  it("changes only the icon: set a glyph, set a picture, remove it", async () => {
    const { body: entry } = await add();
    const set = await call<AddressBookEntry>("PATCH", `/api/address-book/${entry.id}`, { icon: glyph });
    expect(set.status).toBe(200);
    expect(set.body.icon).toEqual(glyph);

    const picture = { kind: "image", data: dataUrl("png", PNG) };
    const image = await call<AddressBookEntry>("PATCH", `/api/address-book/${entry.id}`, { icon: picture });
    expect(image.status).toBe(200);
    expect(image.body.icon).toEqual(picture);
    expect((await call<AddressBookEntry>("PATCH", `/api/address-book/${entry.id}`, { icon: { kind: "image", data: dataUrl("webp", WEBP) } })).status).toBe(200);

    const removed = await call<AddressBookEntry>("PATCH", `/api/address-book/${entry.id}`, { icon: null });
    expect(removed.status).toBe(200);
    expect(removed.body).not.toHaveProperty("icon");
    expect((await call<AddressBookEntry[]>("GET", "/api/address-book")).body[0]).not.toHaveProperty("icon");
  });

  it("never changes the address, chain or name through PATCH", async () => {
    const { body: entry } = await add();
    const res = await call<AddressBookEntry>("PATCH", `/api/address-book/${entry.id}`, {
      icon: glyph,
      address: "0x2222222222222222222222222222222222222222",
      chain: "ethereum",
      label: "Attacker",
    });
    expect(res.status).toBe(200);
    const [stored] = (await call<AddressBookEntry[]>("GET", "/api/address-book")).body;
    expect(stored).toEqual({ ...entry, icon: glyph });
  });

  it("logs the change without the picture", async () => {
    const { body: entry } = await add();
    const data = dataUrl("png", PNG);
    await call("PATCH", `/api/address-book/${entry.id}`, { icon: { kind: "image", data } });
    const [event] = app.store.listEvents({ type: "address-book", limit: 1 });
    expect(event!.level).toBe("info");
    expect(event!.message).toContain("Cold wallet");
    expect(JSON.stringify(event)).not.toContain(data.slice(22));
  });

  it("refuses SVG, a mismatched or broken picture and one over 12 KB", async () => {
    const { body: entry } = await add();
    const patch = (data: string) => call<{ error: string }>("PATCH", `/api/address-book/${entry.id}`, { icon: { kind: "image", data } });
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64")}`;
    expect((await patch(svg)).status).toBe(400);
    expect((await patch("data:image/png,<svg/>")).status).toBe(400);
    // A PNG declared as JPEG, a JPEG made of text, a GIF claiming PNG.
    expect(await patch(dataUrl("jpeg", PNG))).toMatchObject({ status: 400, body: { error: "bad_icon" } });
    expect(await patch(dataUrl("jpeg", Buffer.from("not a jpeg at all")))).toMatchObject({ status: 400, body: { error: "bad_icon" } });
    expect(await patch(dataUrl("png", Buffer.from("GIF89a............")))).toMatchObject({ status: 400, body: { error: "bad_icon" } });
    expect((await patch("data:image/png;base64,iVBORw0KGgo")).status).toBe(400);
    // Only the exact lower-case form: no other casing, parameters or whitespace inside the base64.
    const png = dataUrl("png", PNG);
    expect((await patch(png.replace("image/png", "image/PNG"))).status).toBe(400);
    expect((await patch(png.replace(";base64", ";charset=utf-8;base64"))).status).toBe(400);
    expect((await patch(`${png.slice(0, 40)}\n${png.slice(40)}`)).status).toBe(400);
    expect((await patch(`${png.slice(0, 40)} ${png.slice(40)}`)).status).toBe(400);
    const big = Buffer.concat([Buffer.from(PNG), Buffer.alloc(12 * 1024)]);
    expect(await patch(dataUrl("png", big))).toMatchObject({ status: 400 });
    const justOver = Buffer.concat([Buffer.from(PNG), Buffer.alloc(12 * 1024 - PNG.length + 1)]);
    expect((await patch(dataUrl("png", justOver))).status).toBe(400);
    const atLimit = Buffer.concat([Buffer.from(PNG), Buffer.alloc(12 * 1024 - PNG.length)]);
    expect((await patch(dataUrl("png", atLimit))).status).toBe(200);
    // Refused on add as well.
    await call("DELETE", `/api/address-book/${entry.id}`);
    expect((await add({ kind: "image", data: svg })).status).toBe(400);
    expect((await add({ kind: "image", data: dataUrl("jpeg", PNG) })).status).toBe(400);
  });

  it("answers 404 for an unknown entry", async () => {
    expect((await call<{ error: string }>("PATCH", "/api/address-book/nope", { icon: glyph })).status).toBe(404);
  });

  it("is the owner's alone: no API key may change an icon, whatever its scope", async () => {
    const { body: entry } = await add();
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await call("PATCH", `/api/address-book/${entry.id}`, { icon: glyph }, apiKey(scope));
      expect(res.status, scope).toBe(403);
    }
    expect((await call<AddressBookEntry[]>("GET", "/api/address-book")).body[0]).not.toHaveProperty("icon");
  });
});
