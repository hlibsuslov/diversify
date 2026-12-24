import { CHAINS, ChainKey, PrimaryWallet, PrimaryWalletSet, PrimaryWallets, WalletResiduals } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { PrimaryError, clearPrimary, getPrimary, setPrimary, suggestPrimary } from "../engine/primary-wallet.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";
import { walletResiduals } from "../engine/residuals.ts";

const Ok = z.object({ ok: z.literal(true) });

/**
 * The owner's primary wallet per chain (engine/primary-wallet.ts).
 *
 *   GET    /api/primary-wallets          the primary of each chain, and a suggestion for chains without one
 *   PUT    /api/primary-wallets/:chain   { walletId } or { address } (address book): owner only
 *   DELETE /api/primary-wallets/:chain   owner only
 */
export function registerPrimaryRoutes(r: ZodApi, app: App): void {
  const enabled = () => (Object.keys(CHAINS) as ChainKey[]).filter((c) => app.chains.enabled(c));
  r.get("/api/primary-wallets", { schema: { response: { 200: PrimaryWallets } } }, async () => ({
    primary: enabled().flatMap((c) => {
      const p = getPrimary(app.store, c);
      return p ? [p] : [];
    }),
    suggestions: enabled().flatMap((c) => {
      const s = suggestPrimary(app.store, c);
      return s ? [{ chain: c, ...s }] : [];
    }),
  }));

  r.put(
    "/api/primary-wallets/:chain",
    { schema: { params: z.object({ chain: ChainKey }), body: PrimaryWalletSet, response: { 200: PrimaryWallet } } },
    async (req) => {
      requireOwner(req, "choosing the primary wallet, where money is returned to");
      try {
        const p = setPrimary(app.store, req.params.chain, req.body);
        // Plans made before keep their recipients: only what is planned from now on uses the new primary.
        app.bus.log("warn", "security.primary", `Primary wallet on ${CHAINS[req.params.chain].name} set to ${p.label ?? p.address} (${p.address})`);
        return p;
      } catch (err) {
        if (err instanceof PrimaryError) throw new HttpError(400, err.code, err.message, "Pick one of your wallets on this chain, or an address-book address.");
        throw err;
      }
    },
  );

  // What a wallet holds that no strategy's pot owns: what can be sent without touching another strategy's money.
  r.get("/api/wallets/:id/residuals", { schema: { params: z.object({ id: z.string() }), response: { 200: WalletResiduals } } }, async (req) => {
    const w = app.store.getWallet(req.params.id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    return walletResiduals(app, w);
  });

  r.delete("/api/primary-wallets/:chain", { schema: { params: z.object({ chain: ChainKey }), response: { 200: Ok } } }, async (req) => {
    requireOwner(req, "changing the primary wallet");
    clearPrimary(app.store, req.params.chain);
    app.bus.log("warn", "security.primary", `Primary wallet on ${CHAINS[req.params.chain].name} cleared`);
    return { ok: true as const };
  });
}
