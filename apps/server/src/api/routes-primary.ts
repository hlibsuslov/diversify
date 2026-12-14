import { CHAINS, ChainKey, PrimaryWallet, PrimaryWalletSet, PrimaryWallets, WalletResiduals } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { WalletRow } from "../db/store.ts";
import { PrimaryError, clearPrimary, getPrimary, setPrimary, suggestPrimary } from "../engine/primary-wallet.ts";
import { HttpError, requireOwner, type ZodApi } from "./http.ts";
import { walletBalances } from "./routes-trading.ts";
import { potAmount } from "../engine/settlement.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";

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

/**
 * What a wallet holds against what its strategies' books claim, per asset: free is what no strategy's pot owns and no open
 * trade or transfer holds. A balance that can't be read is an error for the whole answer (see walletBalances).
 */
export async function walletResiduals(app: App, w: WalletRow): Promise<WalletResiduals> {
  const balances = await walletBalances(app, w);
  const strategies = app.store.listStrategies().filter((s) => s.walletId === w.id);
  const claims = new Map<string, Map<string, bigint>>(); // asset -> strategy -> amount
  for (const s of strategies) {
    for (const c of app.store.openCredits(s.id)) {
      if (c.simulated) continue;
      const m = claims.get(c.asset) ?? new Map<string, bigint>();
      m.set(s.id, (m.get(s.id) ?? 0n) + BigInt(c.amount));
      claims.set(c.asset, m);
    }
  }
  const flying = new Map<string, bigint>();
  for (const e of app.store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted", "held"])) {
    if (e.walletId !== w.id || e.params.simulated === true) continue;
    flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + (e.kind === "withdraw" || e.kind === "forward" ? BigInt(e.amountIn) : potAmount(e)));
  }
  return {
    walletId: w.id,
    checkedAt: new Date().toISOString(),
    assets: balances.map((b) => {
      const m = claims.get(b.asset) ?? new Map<string, bigint>();
      const claimed = [...m.values()].reduce((a, v) => a + v, 0n);
      const inFlight = flying.get(b.asset) ?? 0n;
      return {
        asset: b.asset,
        symbol: b.symbol,
        decimals: b.decimals,
        balance: b.amount,
        claimedByPots: claimed.toString(),
        inFlight: inFlight.toString(),
        free: (BigInt(b.amount) - claimed - inFlight).toString(),
        usdValue: b.usdValue,
        strategies: [...m].map(([id, amount]) => {
          const s = strategies.find((x) => x.id === id)!;
          return { strategyId: id, name: s.name, lifecycle: lifecycleOf(app.store, s), amount: amount.toString() };
        }),
      };
    }),
  };
}
