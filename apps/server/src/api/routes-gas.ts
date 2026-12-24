import { BuyFee, BuyFeeQuery, CHAINS, ChainKey, GasStatus, NATIVE } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { FeeLevel } from "../chains/types.ts";
import { errorMessage } from "../chains/registry.ts";
import { HttpError, type ZodApi } from "./request.ts";
import { buyFee } from "../engine/fees.ts";

const IdParam = z.object({ id: z.string() });

/** How long the gas status waits for each fee estimate before reporting it unknown. */
const GAS_FEE_WAIT_MS = 8_000;

/** Stands for any token a strategy pays with, where only "not the native coin" matters. */
const ANY_TOKEN = "token";

/** What a chain's fees come to for a wallet and for one buy. */
export function registerGasRoutes(r: ZodApi, app: App): void {
  r.get("/api/wallets/:id/gas", { schema: { params: IdParam, response: { 200: GasStatus } } }, async (req) => {
    const w = app.store.getWallet(req.params.id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    const d = app.chains.get(w.chain);
    const reserve = BigInt(app.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
    // An RPC that can't answer is "unknown", never a zero balance.
    const native = await d.getBalance(w.address, NATIVE).catch((err: unknown) => {
      throw new HttpError(
        503,
        "balances_unavailable",
        `The wallet's balance can't be read right now: ${errorMessage(err)}`,
        "Retry later; check get_provider_status.",
      );
    });
    // Fee estimates queue behind real buys at a rate-limited venue: each gets a bounded wait, and one that isn't ready in time is
    // reported as unknown (null) instead of holding the whole answer past a client's timeout.
    const fee = async (level: FeeLevel) =>
      Promise.race([d.estimateSwapFee(level).catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), GAS_FEE_WAIT_MS).unref?.())]);
    const [economy, standard, fast] = await Promise.all([fee("economy"), fee("standard"), fee("fast")]);
    const usd = async (v: bigint | null) => (v === null ? null : app.prices.valueUsd(w.chain, NATIVE, v).catch(() => null));
    return {
      native: native.toString(),
      reserve: reserve.toString(),
      swapFee: { economy: economy?.toString() ?? null, standard: standard?.toString() ?? null, fast: fast?.toString() ?? null },
      swapFeeUsd: { economy: await usd(economy), standard: await usd(standard), fast: await usd(fast) },
      runway: economy && economy > 0n ? Number(native / economy) : null,
      low: native < reserve,
    };
  });

  // The panel's "smallest buy at your limit": one buy's fee as the scheduler and the executor count it (engine/fees.ts).
  r.get(
    "/api/chains/:chain/buy-fee",
    { schema: { params: z.object({ chain: ChainKey }), querystring: BuyFeeQuery, response: { 200: BuyFee } } },
    async (req) => {
      const { chain } = req.params;
      if (!app.chains.enabled(chain)) throw new HttpError(404, "not_found", "Chain not enabled");
      const w = req.query.walletId ? app.store.getWallet(req.query.walletId) : null;
      if (req.query.walletId && w?.chain !== chain) throw new HttpError(404, "not_found", "Wallet not found");
      const d = app.chains.get(chain);
      const vault = w?.keySource === "contract";
      const usd = async (level: FeeLevel, asset: string) => {
        const fee = await buyFee(d, level, asset, { vault }).catch(() => null);
        return fee === null ? null : app.prices.valueUsd(chain, NATIVE, fee).catch(() => null);
      };
      const levels = async (asset: string) => ({
        economy: await usd("economy", asset),
        standard: await usd("standard", asset),
        fast: await usd("fast", asset),
      });
      // Any asset but the coin counts as a token here: what matters is that it is approved before the swap.
      return { token: await levels(ANY_TOKEN), native: await levels(NATIVE) };
    },
  );
}
