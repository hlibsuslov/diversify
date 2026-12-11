import { keccak256, toHex } from "viem";
import { CHAINS, NATIVE, normalizeAsset, OwnerTx, VaultOwnerAction, VaultPrepare, VaultPrepared, VaultView, type ChainKey } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { ChainDriver, UnsignedTxRequest, VaultSupport, VaultTokenPolicy } from "../chains/types.ts";
import { publicWallet, setVaultMeta, vaultMeta, type VaultMeta, type WalletRow } from "../db/store.ts";
import { inAddressBook } from "../engine/address-book.ts";
import { basketTokens } from "../engine/planner.ts";
import { STABLECOINS } from "../engine/prices.ts";
import { walletAad } from "../vault/vault.ts";
import { HttpError, requireAdmin, type ZodApi } from "./http.ts";

/** Stored with the vault: the owner's spending caps, converted to token units on each policy sync. */
interface VaultCaps {
  maxTradeUsd: number;
  maxDayUsd: number;
  maxSlippageBps: number;
}

const WRAPPED: Partial<Record<ChainKey, string>> = {
  ethereum: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  bsc: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
};

/**
 * Non-custodial vaults: the user connects their wallet, signs one transaction to create a vault
 * owned by that wallet, and the server only ever holds the vault's operator key. Every
 * owner-only change is returned as an unsigned transaction for the browser wallet.
 */
export function registerVaultRoutes(r: ZodApi, app: App): void {
  const support = (chain: ChainKey): { driver: ChainDriver; vault: VaultSupport } => {
    const driver = app.chains.get(chain);
    if (!driver.vault || !driver.vault.factory())
      throw new HttpError(400, "vault_unavailable", `Vaults aren't available on ${CHAINS[chain].name} (no factory configured)`);
    return { driver, vault: driver.vault };
  };
  const vaultWallet = (id: string): { wallet: WalletRow; meta: VaultMeta } => {
    const wallet = app.store.getWallet(id);
    const meta = wallet ? vaultMeta(app.store, id) : null;
    if (!wallet || wallet.keySource !== "contract" || !meta) throw new HttpError(404, "not_found", "Vault wallet not found");
    return { wallet, meta };
  };
  const ownerTx = (tx: UnsignedTxRequest, description: string): z.infer<typeof OwnerTx> => ({ ...tx, description });

  /** Spend tokens (inputs and route hops) and buy tokens (basket items), with caps in token units. */
  const policies = async (wallet: WalletRow, caps: VaultCaps): Promise<VaultTokenPolicy[]> => {
    const inputs = new Set<string>([WRAPPED[wallet.chain], ...(STABLECOINS[wallet.chain] ?? [])].filter((t): t is string => Boolean(t)));
    const outs = new Set<string>();
    for (const s of app.store.listStrategies().filter((x) => x.walletId === wallet.id)) {
      for (const t of s.triggerAssets) if (t !== "*" && t !== NATIVE) inputs.add(normalizeAsset(wallet.chain, t));
      for (const t of basketTokens(app.store, s)) outs.add(t);
    }
    const result: VaultTokenPolicy[] = [];
    for (const token of new Set([...inputs, ...outs])) {
      const isIn = inputs.has(token);
      const perTrade = isIn ? await app.prices.amountForUsd(wallet.chain, token, caps.maxTradeUsd) : 0n;
      const perDay = isIn ? await app.prices.amountForUsd(wallet.chain, token, caps.maxDayUsd) : 0n;
      if (isIn && (perTrade === null || perDay === null)) throw new HttpError(409, "no_price", `No USD price for ${token}; can't set its caps`);
      result.push({ token, allowIn: isIn, allowOut: outs.has(token), allowHop: isIn, maxPerTrade: perTrade ?? 0n, maxPerDay: perDay ?? 0n });
    }
    return result;
  };

  /** Pools the operator may route through: the deepest V3 pools of every policy token (owner signs them). */
  const pools = async (vault: VaultSupport, wallet: WalletRow): Promise<string[]> => {
    const tokens = (await policies(wallet, { maxTradeUsd: 1, maxDayUsd: 1, maxSlippageBps: 100 }).catch(() => [])).map((p) => p.token);
    return vault.suggestPools(tokens);
  };

  const view = async (wallet: WalletRow, meta: VaultMeta): Promise<z.infer<typeof VaultView>> => {
    const { vault } = support(wallet.chain);
    const wanted = new Set<string>();
    for (const s of app.store.listStrategies().filter((x) => x.walletId === wallet.id)) for (const t of basketTokens(app.store, s)) wanted.add(t);
    const state = await vault.readVault(wallet.address, [...wanted]);
    if (state.deployed !== meta.deployed) setVaultMeta(app.store, wallet.id, { ...meta, deployed: state.deployed });
    const allowed = new Set(state.policies.filter((p) => p.allowOut).map((p) => p.token.toLowerCase()));
    return {
      walletId: wallet.id,
      address: wallet.address,
      owner: meta.owner,
      operator: meta.operator,
      deployed: state.deployed,
      paused: state.paused,
      operatorActive: state.operator?.toLowerCase() === meta.operator.toLowerCase(),
      missingTokens: state.deployed ? [...wanted].filter((t) => !allowed.has(t.toLowerCase())) : [...wanted],
    };
  };

  r.post("/api/vaults/prepare", { schema: { body: VaultPrepare, response: { 200: VaultPrepared } } }, async (req) => {
    requireAdmin(req);
    if (!app.vault.unlocked) throw new HttpError(423, "vault_locked", "Unlock the key vault: the operator key is stored there");
    const { chain, label } = req.body;
    const { driver, vault } = support(chain);
    if (!driver.isValidAddress(req.body.owner)) throw new HttpError(400, "bad_owner", "Invalid owner address");
    const owner = normalizeAsset(chain, req.body.owner);

    // A dedicated operator key per vault: revoking or rotating one never affects other vaults.
    const op = driver.generateKey();
    const salt = keccak256(toHex(`diversify:${owner}:${Date.now()}`));
    const address = normalizeAsset(chain, await vault.predict(owner, salt));
    const id = crypto.randomUUID();
    let secret: Uint8Array;
    try {
      secret = app.vault.encrypt(op.secret, walletAad({ id, chain, address }));
    } finally {
      op.secret.fill(0);
    }
    const caps: VaultCaps = { maxTradeUsd: req.body.maxTradeUsd, maxDayUsd: req.body.maxDayUsd, maxSlippageBps: req.body.maxSlippageBps };
    const wallet = app.store.insertWallet({ id, chain, address, label, role: "deposit", secret, keySource: "contract" });
    setVaultMeta(app.store, id, { owner, operator: normalizeAsset(chain, op.address), salt, deployed: false, ...caps });

    const createTx = await vault.ownerTx.create(owner, salt, {
      operator: op.address,
      guardian: null,
      maxSlippageBps: caps.maxSlippageBps,
      twapWindowSec: 1800,
      tokens: await policies(wallet, caps),
      destinations: [],
      pools: await pools(vault, wallet),
      gasRefundCapPerTx: 0n,
      gasRefundCapPerDay: 0n,
    });
    app.bus.log("info", "vaults", `Vault prepared for ${owner} on ${CHAINS[chain].name}: ${address} (operator ${op.address})`);
    return { wallet: publicWallet(app.store.getWallet(id)!), createTx: ownerTx(createTx, "Create your diversify vault (you stay its owner)") };
  });

  r.get("/api/vaults/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: VaultView } } }, async (req) => {
    const { wallet, meta } = vaultWallet(req.params.id);
    return view(wallet, meta);
  });

  r.post(
    "/api/vaults/:id/owner-tx",
    { schema: { params: z.object({ id: z.string() }), body: VaultOwnerAction, response: { 200: z.object({ txs: z.array(OwnerTx) }) } } },
    async (req) => ({ txs: await ownerAction(req) }),
  );

  const ownerAction = async (req: {
    principal: unknown;
    params: { id: string };
    body: z.infer<typeof VaultOwnerAction>;
  }): Promise<z.infer<typeof OwnerTx>[]> => {
    requireAdmin(req as Parameters<typeof requireAdmin>[0]);
    const { wallet, meta } = vaultWallet(req.params.id);
    const { vault, driver } = support(wallet.chain);
    const a = req.body;
    switch (a.action) {
      case "sync_policy": {
        const caps = { maxTradeUsd: meta.maxTradeUsd ?? 100, maxDayUsd: meta.maxDayUsd ?? 500, maxSlippageBps: meta.maxSlippageBps ?? 150 };
        return [
          ownerTx(
            vault.ownerTx.setTokenPolicies(wallet.address, await policies(wallet, caps)),
            "Allow the vault to buy your basket tokens (caps in USD converted at current prices)",
          ),
          ownerTx(vault.ownerTx.setPools(wallet.address, await pools(vault, wallet), true), "Allow routing through these liquid pools only"),
        ];
      }
      case "pause":
        return [ownerTx(vault.ownerTx.pause(wallet.address), "Pause the service: the operator can't trade until you unpause")];
      case "unpause":
        return [ownerTx(vault.ownerTx.unpause(wallet.address), "Resume the service")];
      case "revoke_operator":
        return [
          ownerTx(
            vault.ownerTx.setOperator(wallet.address, "0x0000000000000000000000000000000000000000"),
            "Revoke this service's access to your vault permanently",
          ),
        ];
      case "withdraw_all": {
        if (!driver.isValidAddress(a.to)) throw new HttpError(400, "bad_address", "Invalid address");
        const tokens = new Set<string>([
          ...(await policies(wallet, { maxTradeUsd: 1, maxDayUsd: 1, maxSlippageBps: 100 }).catch(() => [])).map((p) => p.token),
        ]);
        return [ownerTx(vault.ownerTx.withdrawAll(wallet.address, [...tokens], a.to), "Withdraw everything from the vault to your address")];
      }
      case "set_destination": {
        // Vault destinations mirror the server's address book: the owner signs each one on-chain too.
        if (a.allowed && !inAddressBook(app.store, wallet.chain, a.destination))
          throw new HttpError(400, "not_in_address_book", "Add the address to the address book first");
        return [
          ownerTx(
            vault.ownerTx.setDestination(wallet.address, a.destination, a.allowed),
            a.allowed ? "Allow forwarding bought tokens to this address" : "Remove this forwarding address",
          ),
        ];
      }
    }
  };
}
