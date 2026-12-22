import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { CHAINS, type ChainKey, type VaultPrepared, type Wallet } from "@diversify/shared";
import { api, ApiError } from "@/lib/api";
import { tNow } from "@/lib/i18n";

import { qk } from "@/lib/query-keys";

type Prepared = z.infer<typeof VaultPrepared>;

/** Where the creation flow is, for the progress list in the dialog. */
export type VaultStep = "connect" | "prepare" | "sign" | "confirm";

class VaultFlowError extends Error {}

const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wallet-extension failures (EIP-1193 code 4001) in plain language; everything else keeps its message. */
function explain(err: unknown): Error {
  if (err instanceof VaultFlowError || err instanceof ApiError) return err;
  const e = err as { code?: number; message?: string } | undefined;
  if (e?.code === 4001 || /reject|denied|cancel/i.test(e?.message ?? "")) return new Error(tNow("vaultFlow.declined"));
  if (e?.code === -32002) return new Error(tNow("auth.walletErrors.pending"));
  return new Error(e?.message ? tNow("auth.walletErrors.walletSaid", { text: e.message }) : tNow("vaultFlow.walletTrouble"));
}

async function switchChain(eth: Eip1193Provider, chain: ChainKey, chainId: number) {
  const current = (await eth.request({ method: "eth_chainId" })) as string;
  if (parseInt(current, 16) === chainId) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex(chainId) }] });
  } catch (err) {
    if ((err as { code?: number }).code === 4902) throw new VaultFlowError(tNow("vaultFlow.addNetwork", { chain: CHAINS[chain].name }));
    throw err;
  }
}

/** Polls the wallet's own RPC for the receipt. Resolves false on a revert, null when it takes too long. */
async function waitForReceipt(eth: Eip1193Provider, hash: string): Promise<boolean | null> {
  for (let i = 0; i < 90; i++) {
    const receipt = (await eth.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status?: string } | null;
    if (receipt) return receipt.status !== "0x0";
    await sleep(2500);
  }
  return null;
}

/**
 * Non-custodial vault in one pass: connect the owner's browser wallet, let the server prepare the vault
 * (it keeps only the limited operator key), have the owner send the one creation transaction, wait for it.
 */
export function useCreateVault() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: async ({
      chain,
      label,
      onStep,
    }: {
      chain: ChainKey;
      label: string;
      onStep: (step: VaultStep) => void;
    }): Promise<{ wallet: Wallet; confirmed: boolean }> => {
      const eth = window.ethereum;
      if (!eth) throw new VaultFlowError(tNow("auth.walletErrors.noEvm"));

      let owner: string;
      let prepared: Prepared;
      try {
        onStep("connect");
        const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
        if (!accounts[0]) throw new VaultFlowError(tNow("auth.walletErrors.noAccount"));
        owner = accounts[0];
        onStep("prepare");
        prepared = await api.post<Prepared>("/vaults/prepare", { chain, owner, label });
      } catch (err) {
        throw explain(err);
      }

      const { wallet, createTx } = prepared;
      let hash: string;
      try {
        onStep("sign");
        await switchChain(eth, chain, createTx.chainId);
        hash = (await eth.request({
          method: "eth_sendTransaction",
          params: [{ from: owner, to: createTx.to, data: createTx.data, value: hex(BigInt(createTx.value)) }],
        })) as string;
      } catch (err) {
        // Nothing was sent, so nothing was deployed: drop the draft wallet instead of leaving it in the list.
        await api.delete(`/wallets/${wallet.id}`).catch(() => undefined);
        await qc.invalidateQueries({ queryKey: qk.wallets });
        throw explain(err);
      }

      onStep("confirm");
      await qc.invalidateQueries({ queryKey: qk.wallets });
      const ok = await waitForReceipt(eth, hash);
      if (ok === false) {
        await api.delete(`/wallets/${wallet.id}`).catch(() => undefined);
        await qc.invalidateQueries({ queryKey: qk.wallets });
        throw new VaultFlowError(tNow("vaultFlow.txFailed"));
      }
      // Asking for the vault makes the server re-read the chain and mark it deployed.
      await api.get(`/vaults/${wallet.id}`).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: qk.wallets });
      return { wallet, confirmed: ok === true };
    },
  });
}
