import { randomUUID } from "node:crypto";
import { AddressBookCreate, AddressBookEntry, CHAINS, type ChainKey, normalizeAsset } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { Store } from "../db/store.ts";
import { addressBook, BOOK_KEY, inAddressBook } from "../engine/address-book.ts";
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
}
