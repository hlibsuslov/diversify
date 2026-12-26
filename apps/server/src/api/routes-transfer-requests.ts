import { coinText } from "../engine/coin-text.ts";
import { randomUUID } from "node:crypto";
import { CHAINS, NATIVE, TransferRequest, TransferRequestCreate, TransferRequestStatus, normalizeAsset } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { WalletRow } from "../db/store.ts";
import { inAddressBook } from "../engine/address-book.ts";
import { queueWithdrawal } from "../engine/withdrawals.ts";
import { assertSameMode, walletTurn } from "./funding.ts";
import { assertKeyReach } from "./key-reach.ts";
import { HttpError, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { transferFeeReserve } from "./fee-reserve.ts";
import { walletResiduals } from "../engine/residuals.ts";

/** How long the owner has to decide: past it the request lapses and the agent asks again with fresh balances. */
const TTL_MS = 30 * 60_000;
/** Pending requests at once: an agent can't bury the owner in them. */
const MAX_PENDING = 20;
const KEY = (id: string) => `transferreq:${id}`;
/** Decided or lapsed requests are kept this long, then forgotten (the withdrawals they started stay in Activity). */
const RETAIN_MS = 7 * 24 * 60 * 60_000;

const assetOf = (w: WalletRow, a: string) => (a === NATIVE ? NATIVE : normalizeAsset(w.chain, a));

/** Every request, newest first, a lapsed one marked expired (and written so). */
function listRequests(app: App): TransferRequest[] {
  const rows = app.store.db.prepare("SELECT value FROM settings WHERE key LIKE 'transferreq:%'").all() as { value: string }[];
  const now = Date.now();
  return rows
    .map((r) => JSON.parse(r.value) as TransferRequest)
    .filter((t) => {
      if (t.status === "pending" || !t.decidedAt || now - Date.parse(t.decidedAt) < RETAIN_MS) return true;
      app.store.db.prepare("DELETE FROM settings WHERE key = ?").run(KEY(t.id));
      return false;
    })
    .map((t) => {
      if (t.status !== "pending" || Date.parse(t.expiresAt) > now) return t;
      const expired = { ...t, status: "expired" as const, decidedAt: new Date(now).toISOString() };
      app.store.setKv(KEY(t.id), expired);
      return expired;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function requestOr404(app: App, id: string): TransferRequest {
  const t = listRequests(app).find((r) => r.id === id);
  if (!t) throw new HttpError(404, "not_found", "No transfer request with this id");
  return t;
}

/** The request while it still waits for the owner and nothing stops transfers; otherwise the reason it can't be approved. */
function approvableOrThrow(app: App, id: string): TransferRequest {
  const t = requestOr404(app, id);
  if (t.status !== "pending") throw new HttpError(409, `request_${t.status}`, `This request is ${t.status}`);
  if (app.store.getSettings().killSwitch) throw new HttpError(409, "kill_switch", "The emergency stop is on", "Turn it off, then approve.");
  return t;
}

/**
 * The wallets and amounts of a transfer between two of the owner's wallets, checked against what is free on the source now (pots,
 * open buys and transfers in flight are never touched). Throws the reason it can't be.
 */
async function checkTransfer(app: App, body: Pick<TransferRequestCreate, "fromWalletId" | "toWalletId" | "assets">) {
  const from = app.store.getWallet(body.fromWalletId);
  const to = app.store.getWallet(body.toWalletId);
  if (!from || !to) throw new HttpError(404, "not_found", "Wallet not found");
  if (from.id === to.id) throw new HttpError(400, "same_wallet", "That is the same wallet");
  if (from.chain !== to.chain)
    throw new HttpError(400, "other_chain", `The wallets are on different chains (${CHAINS[from.chain].name}, ${CHAINS[to.chain].name})`);
  if (!from.hasKey) throw new HttpError(400, "watch_only", "The source wallet is watch-only: nothing can be sent from it");
  // A watch-only wallet can be added with any address by an admin key: it counts as the owner's only once the owner put its address in
  // the address book (which takes the master password). A wallet whose key the vault holds is the owner's.
  if (!to.hasKey && !inAddressBook(app.store, to.chain, to.address)) {
    throw new HttpError(
      400,
      "not_owned",
      "The destination is a watch-only wallet whose address is not in your address book",
      "Add it to the address book first, or pick a wallet with a key.",
    );
  }
  const residuals = await walletResiduals(app, from);
  const assets = body.assets.map((a) => ({ asset: assetOf(from, a.asset), amount: a.amount }));
  const seen = new Set<string>();
  for (const a of assets) {
    if (seen.has(a.asset)) throw new HttpError(400, "duplicate_asset", `${a.asset} is listed twice`);
    seen.add(a.asset);
    if (BigInt(a.amount) <= 0n) throw new HttpError(400, "bad_amount", "Amounts must be above zero");
    const free = BigInt(residuals.assets.find((r) => r.asset === a.asset)?.free ?? "0");
    if (BigInt(a.amount) > (free > 0n ? free : 0n)) {
      throw new HttpError(
        409,
        "not_free",
        `Only ${coinText(app.store, from.chain, a.asset, free > 0n ? free : 0n)} is free on the source wallet; the rest belongs to pots or open operations`,
      );
    }
  }
  // Each transfer's network fee is paid in the chain's coin, out of the free part (ADR 0006): with the coin sent, it has to cover both.
  let coinNeeded = BigInt(assets.find((a) => a.asset === NATIVE)?.amount ?? "0");
  const planned: { asset: string; amount: string; feeReserve: bigint }[] = [];
  for (const a of assets) {
    const feeReserve = await transferFeeReserve(app, from, a.asset, to.address);
    coinNeeded += feeReserve;
    planned.push({ ...a, feeReserve });
  }
  const coinFree = BigInt(residuals.assets.find((r) => r.asset === NATIVE)?.free ?? "0");
  if (coinNeeded > (coinFree > 0n ? coinFree : 0n)) {
    throw new HttpError(
      409,
      "fee_not_free",
      `The transfers and their network fees need ${coinText(app.store, from.chain, NATIVE, coinNeeded)}; only ${coinText(app.store, from.chain, NATIVE, coinFree > 0n ? coinFree : 0n)} of it is free on the source wallet`,
      "Top up the source wallet's coin, or move less of it.",
    );
  }
  return { from, to, assets, planned };
}

export function registerTransferRequestRoutes(r: ZodApi, app: App): void {
  r.get(
    "/api/transfer-requests",
    { schema: { querystring: z.object({ status: TransferRequestStatus.optional() }), response: { 200: z.array(TransferRequest) } } },
    async (req) => listRequests(app).filter((t) => !req.query.status || t.status === req.query.status),
  );

  r.get("/api/transfer-requests/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: TransferRequest } } }, async (req) =>
    requestOr404(app, req.params.id),
  );

  // Asking moves nothing: an admin API key (an agent) may, for the owner's own wallets only.
  r.post("/api/transfer-requests", { schema: { body: TransferRequestCreate, response: { 200: TransferRequest } } }, async (req) => {
    requireAdmin(req);
    if (listRequests(app).filter((t) => t.status === "pending").length >= MAX_PENDING) {
      throw new HttpError(429, "too_many_requests", `${MAX_PENDING} transfer requests already wait for the owner`, "Wait for the owner to decide on them.");
    }
    const { from, to, assets } = await checkTransfer(app, req.body);
    assertKeyReach(app, req); // the balances were waited for
    const now = Date.now();
    const p = req.principal!;
    const t: TransferRequest = {
      id: randomUUID(),
      chain: from.chain,
      fromWalletId: from.id,
      toWalletId: to.id,
      toAddress: to.address,
      assets,
      note: req.body.note ?? null,
      requestedBy: p.kind === "apikey" ? `API key (${p.scope})` : "owner",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + TTL_MS).toISOString(),
      status: "pending",
      decidedAt: null,
      groupId: null,
    };
    app.store.setKv(KEY(t.id), t);
    app.bus.log("warn", "transfer.requested", `Transfer requested from ${from.label} to ${to.label}: waits for the owner's approval`, {
      walletId: from.id,
      requestId: t.id,
    });
    return t;
  });

  // Carrying it out is the owner's alone (OWNER_ONLY in http.ts): the balances are checked again, then it runs as a withdrawal group.
  r.post("/api/transfer-requests/:id/approve", { schema: { params: z.object({ id: z.string() }), response: { 200: TransferRequest } } }, async (req) => {
    requireOwner(req, "approving a transfer");
    const t = approvableOrThrow(app, req.params.id);
    const mode = app.store.getSettings().tradingMode;
    const groupId = `transfer-${t.id}`;
    // In the source wallet's turn, like a withdrawal: the free balance read here is not also spent by one queued meanwhile.
    const { from, to, approved } = await walletTurn(t.fromWalletId, async () => {
      const { from, to, planned } = await checkTransfer(app, t);
      // The destination must still be the wallet the request named, at the same address.
      if (to.address !== t.toAddress) throw new HttpError(409, "destination_changed", "The destination wallet is not the one the request named");
      assertSameMode(app, mode);
      // The balances and fees were waited for: rejected, lapsed or stopped meanwhile, nothing is sent.
      approvableOrThrow(app, t.id);
      app.store.assertNotRemoved(to.id);
      const approved: TransferRequest = { ...t, status: "approved", decidedAt: new Date().toISOString(), groupId };
      // Decided and queued together, with no wait in between: a rejection from here on finds the request approved.
      app.store.transaction(() => {
        app.store.setKv(KEY(t.id), approved);
        // The chain's coin goes last, so the transfers before it can pay their fees.
        for (const a of [...planned].sort((x, y) => Number(x.asset === NATIVE) - Number(y.asset === NATIVE))) {
          queueWithdrawal(app.store, app.bus, from, { ...a, to: to.address, mode, groupId, idempotencyKey: `${groupId}:${a.asset}` });
        }
      });
      return { from, to, approved };
    });
    app.bus.log("warn", "transfer.approved", `Transfer from ${from.label} to ${to.label} approved by the owner`, { walletId: from.id, requestId: t.id });
    void app.executor.tick();
    return approved;
  });

  r.post("/api/transfer-requests/:id/reject", { schema: { params: z.object({ id: z.string() }), response: { 200: TransferRequest } } }, async (req) => {
    requireOwner(req, "rejecting a transfer");
    const t = requestOr404(app, req.params.id);
    if (t.status !== "pending") throw new HttpError(409, `request_${t.status}`, `This request is ${t.status}`);
    const rejected: TransferRequest = { ...t, status: "rejected", decidedAt: new Date().toISOString() };
    app.store.setKv(KEY(t.id), rejected);
    app.bus.log("info", "transfer.rejected", "Transfer request rejected by the owner", { requestId: t.id });
    return rejected;
  });
}
