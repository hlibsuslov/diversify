import { randomUUID } from "node:crypto";
import {
  AddressBookCreate,
  AddressBookEntry,
  AddressBookIconUpdate,
  CHAINS,
  type ChainKey,
  type DestinationIcon,
  destinationAddresses,
  destinationImageProblem,
  normalizeAsset,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { publicExecution, type Store } from "../db/store.ts";
import { addressBook, BOOK_KEY, inAddressBook, removeFromBook } from "../engine/address-book.ts";
import { HttpError, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { toHttp } from "./routes-keys.ts";

/** Funds may only leave a wallet towards an address the owner put in the book. */
export function assertInAddressBook(store: Store, chain: ChainKey, address: string): void {
  if (!inAddressBook(store, chain, address)) {
    throw new HttpError(400, "not_in_address_book", `${address} is not in the address book for ${CHAINS[chain].name}. Add it there first.`);
  }
}

/** The schema checks the shape of a picture; this checks what it decodes to: its size and that its bytes are the declared type. */
function assertIcon(icon: DestinationIcon | null | undefined): void {
  if (icon?.kind !== "image") return;
  const problem = destinationImageProblem(icon.data);
  if (problem === "too_large") throw new HttpError(400, "icon_too_large", "The picture is too large: at most 12 KB");
  if (problem) throw new HttpError(400, "bad_icon", "The picture must be a PNG, JPEG or WebP image");
}

export function registerBookRoutes(r: ZodApi, app: App): void {
  r.get("/api/address-book", { schema: { response: { 200: z.array(AddressBookEntry) } } }, async () => addressBook(app.store));

  r.post("/api/address-book", { schema: { body: AddressBookCreate, response: { 200: AddressBookEntry } } }, async (req) => {
    requireAdmin(req);
    const { chain, label, icon } = req.body;
    if (!app.chains.get(chain).isValidAddress(req.body.address)) throw new HttpError(400, "bad_address", "Invalid address for this network");
    assertIcon(icon);
    await app.passwords.check(
      req,
      () => app.vault.verifyPassword(req.body.password),
      (err) => {
        app.bus.log("warn", "address-book", "Address book change refused: wrong master password");
        return toHttp(err);
      },
    );
    const address = normalizeAsset(chain, req.body.address);
    const book = addressBook(app.store);
    if (book.some((e) => e.chain === chain && e.address === address)) throw new HttpError(409, "duplicate", "Already in the address book");
    const entry: AddressBookEntry = { id: randomUUID(), chain, address, label, createdAt: new Date().toISOString(), ...(icon ? { icon } : {}) };
    app.store.setKv(BOOK_KEY, [...book, entry]);
    app.bus.log("warn", "address-book", `Address added to the book: ${label} ${address} (${CHAINS[chain].name})`);
    return entry;
  });

  // The icon only: where money may go (address, chain) and the name it is known by stay as they were added.
  r.patch(
    "/api/address-book/:id",
    { schema: { params: z.object({ id: z.string() }), body: AddressBookIconUpdate, response: { 200: AddressBookEntry } } },
    async (req) => {
      requireOwner(req, "change an address-book icon");
      const book = addressBook(app.store);
      const entry = book.find((e) => e.id === req.params.id);
      if (!entry) throw new HttpError(404, "not_found", "Not in the address book");
      const { icon } = req.body;
      assertIcon(icon);
      const { icon: _old, ...rest } = entry;
      const next: AddressBookEntry = icon ? { ...rest, icon } : rest;
      app.store.setKv(
        BOOK_KEY,
        book.map((e) => (e.id === entry.id ? next : e)),
      );
      app.bus.log("info", "address-book", `Address book icon ${icon ? `set (${icon.kind})` : "removed"}: ${entry.label}`);
      return next;
    },
  );

  r.delete(
    "/api/address-book/:id",
    { schema: { params: z.object({ id: z.string() }), response: { 200: z.object({ ok: z.literal(true), cancelled: z.number() }) } } },
    async (req) => {
      requireAdmin(req);
      const entry = addressBook(app.store).find((e) => e.id === req.params.id);
      if (!entry) throw new HttpError(404, "not_found", "Not in the address book");
      const users = app.store
        .listStrategies()
        .filter((s) => s.lifecycle !== "archived")
        .filter((s) => destinationAddresses(s.destination).some((a) => normalizeAsset(entry.chain, a) === entry.address));
      if (users.length) throw new HttpError(409, "in_use", `Strategies forward to it: ${users.map((s) => s.name).join(", ")}`);
      const cancelled = removeFromBook(app.store, entry);
      app.bus.log("warn", "address-book", `Address removed from the book: ${entry.label} ${entry.address}`, { cancelled: cancelled.map((e) => e.id) });
      for (const e of cancelled) app.bus.publish({ type: "execution", execution: publicExecution(e) });
      return { ok: true as const, cancelled: cancelled.length };
    },
  );
}
