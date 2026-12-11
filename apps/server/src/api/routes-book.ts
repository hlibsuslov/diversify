import { randomUUID } from "node:crypto";
import { AddressBookCreate, AddressBookEntry, CHAINS, ChainKey, NATIVE, normalizeAsset } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { Store } from "../db/store.ts";
import { addressBook, BOOK_KEY, inAddressBook } from "../engine/address-book.ts";
import { IconService } from "../tokens/icons.ts";
import { HttpError, requireAdmin, type ZodApi } from "./http.ts";
import { toHttp } from "./routes-keys.ts";

/** Funds may only leave a wallet towards an address the owner put in the book. */
export function assertInAddressBook(store: Store, chain: ChainKey, address: string): void {
  if (!inAddressBook(store, chain, address)) {
    throw new HttpError(400, "not_in_address_book", `${address} is not in the address book for ${CHAINS[chain].name}. Add it there first.`);
  }
}

export function registerBookRoutes(r: ZodApi, app: App): void {
  r.get("/api/address-book", { schema: { response: { 200: z.array(AddressBookEntry) } } }, async () => addressBook(app.store));

  r.post("/api/address-book", { schema: { body: AddressBookCreate, response: { 200: AddressBookEntry } } }, async (req) => {
    requireAdmin(req);
    const { chain, label } = req.body;
    if (!app.chains.get(chain).isValidAddress(req.body.address)) throw new HttpError(400, "bad_address", "Invalid address for this network");
    await app.vault.verifyPassword(req.body.password).catch((err: unknown) => {
      app.bus.log("warn", "address-book", "Address book change refused: wrong master password");
      throw toHttp(err);
    });
    const address = normalizeAsset(chain, req.body.address);
    const book = addressBook(app.store);
    if (book.some((e) => e.chain === chain && e.address === address)) throw new HttpError(409, "duplicate", "Already in the address book");
    const entry = { id: randomUUID(), chain, address, label, createdAt: new Date().toISOString() };
    app.store.setKv(BOOK_KEY, [...book, entry]);
    app.bus.log("warn", "address-book", `Address added to the book: ${label} ${address} (${CHAINS[chain].name})`);
    return entry;
  });

  r.delete("/api/address-book/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: z.object({ ok: z.literal(true) }) } } }, async (req) => {
    requireAdmin(req);
    const book = addressBook(app.store);
    const entry = book.find((e) => e.id === req.params.id);
    if (!entry) throw new HttpError(404, "not_found", "Not in the address book");
    const users = app.store.listStrategies().filter((s) => s.destination.mode === "forward" && s.destination.address === entry.address);
    if (users.length) throw new HttpError(409, "in_use", `Strategies forward to it: ${users.map((s) => s.name).join(", ")}`);
    app.store.setKv(
      BOOK_KEY,
      book.filter((e) => e.id !== entry.id),
    );
    app.bus.log("warn", "address-book", `Address removed from the book: ${entry.label} ${entry.address}`);
    return { ok: true as const };
  });

  const icons = new IconService(app.config.dataDir, app.store);
  r.get("/api/tokens/:chain/:address/icon", { schema: { params: z.object({ chain: ChainKey, address: z.string().max(64) }) } }, async (req, reply) => {
    const { chain, address } = req.params;
    const asset = address === NATIVE ? NATIVE : normalizeAsset(chain, address);
    const icon = await icons.get(chain, asset);
    if (!icon) return reply.code(404).header("cache-control", "public, max-age=3600").send({ error: "not_found", message: "No icon" });
    return (
      reply
        .header("content-type", icon.type)
        .header("cache-control", "public, max-age=604800, immutable")
        .header("x-content-type-options", "nosniff")
        // SVGs are served from our origin: forbid scripts if someone opens one directly.
        .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
        .send(icon.body)
    );
  });
}
