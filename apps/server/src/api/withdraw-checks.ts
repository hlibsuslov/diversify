import { randomUUID } from "node:crypto";
import { CHAINS, normalizeAsset } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import type { ChainDriver } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { addressBook, BOOK_KEY, isAllowedTransferDestination } from "../engine/address-book.ts";
import { isBlockedAddress } from "../engine/primary-wallet.ts";
import { HttpError, requireOwner } from "./request.ts";

/** An address a withdrawal can go to at all. */
export function assertRecipient(driver: ChainDriver, w: WalletRow, to: string): void {
  if (!driver.isValidAddress(to)) throw new HttpError(400, "bad_address", "Invalid destination address");
  if (normalizeAsset(w.chain, to) === normalizeAsset(w.chain, w.address)) throw new HttpError(400, "same_wallet", "That is the same wallet");
  // Zero, burn and system addresses: what is sent there is lost.
  if (isBlockedAddress(w.chain, to)) throw new HttpError(400, "blocked_address", "That is a zero, burn or system address: nothing can be sent there");
}

/**
 * What the owner has to confirm with the master password before anything is read or queued: a recipient that is neither in the address book
 * nor one of the wallets, and taking money credited to strategies or owed to lanes (ADR 0006). One password given for both is checked once.
 * `confirmedTo`: the recipient was confirmed and not saved, so what is queued now has to remember it (queueWithdrawal).
 */
export async function confirmWithdrawal(
  app: App,
  req: FastifyRequest,
  w: WalletRow,
  body: { to: string; confirmNewAddress?: { password: string; saveAs?: string | undefined } | undefined; spendCommitted?: { password: string } | undefined },
): Promise<{ confirmedTo: boolean }> {
  const { to, spendCommitted } = body;
  const isNew = !isAllowedTransferDestination(app.store, w.chain, to);
  const confirm = isNew ? body.confirmNewAddress : undefined;
  if (isNew) {
    if (!confirm) {
      throw new HttpError(
        400,
        "not_in_address_book",
        `${to} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`,
        "Confirm the new address with the master password (confirmNewAddress), or add it to the address book first.",
      );
    }
    // A new recipient takes what adding it to the address book takes: the master password, so a stolen session can't send out.
    await app.passwords.check(
      req,
      () => app.vault.verifyPassword(confirm.password),
      (err) => {
        app.bus.log("warn", "withdraw", "Withdrawal to a new address refused: wrong master password");
        return new HttpError(403, "bad_password", err instanceof Error ? err.message : "Wrong master password");
      },
    );
    if (confirm.saveAs) {
      const address = normalizeAsset(w.chain, to);
      const book = addressBook(app.store);
      if (!book.some((e) => e.chain === w.chain && e.address === address)) {
        app.store.setKv(BOOK_KEY, [...book, { id: randomUUID(), chain: w.chain, address, label: confirm.saveAs, createdAt: new Date().toISOString() }]);
        app.bus.log("warn", "address-book", `Address added to the book: ${confirm.saveAs} ${address} (${CHAINS[w.chain].name})`);
      }
    }
    app.bus.log("warn", "withdraw", `Withdrawal to a new address confirmed by the owner: ${to}`, { walletId: w.id });
  }
  const confirmed = { confirmedTo: confirm !== undefined && !confirm.saveAs };
  if (!spendCommitted) return confirmed;
  requireOwner(req, "withdrawing money credited to strategies");
  if (confirm?.password === spendCommitted.password) return confirmed;
  // What the vault says stays in the log: the caller learns only that the password was not accepted.
  await app.passwords.check(
    req,
    () => app.vault.verifyPassword(spendCommitted.password),
    (err) => {
      app.bus.log("warn", "withdraw", "Withdrawal of money credited to strategies refused: wrong master password", {
        walletId: w.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return new HttpError(403, "bad_password", "Wrong master password");
    },
  );
  return confirmed;
}
