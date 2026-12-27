import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import type { AuthAdmin, AuthChallenge as AuthChallengeSchema } from "@diversify/shared";
import { api, ApiError } from "@/lib/api";
import { base58Encode } from "@/lib/base58";
import { react } from "@/features/live/engine-news";
import { tNow } from "@/lib/i18n";
import { forgetAllButSession } from "@/hooks/use-session";
import { qk } from "@/lib/query-keys";
import { rememberWallet } from "./last-wallet";
import { SIGN_IN_WALLETS_KEY } from "./sign-in-wallets";
import { discoveredWallets, type DiscoveredWallet, type EvmWallet, type SolanaWallet, type WalletKind } from "./wallet-discovery";

export type { WalletKind } from "./wallet-discovery";

type Challenge = z.infer<typeof AuthChallengeSchema>;

/** Why a sign-in attempt stopped. The sign-in screen picks its icon, title and placement from this. */
export type SignInFailure = "rejected" | "pending" | "noAccount" | "wrongCode" | "wrongPassword" | "notOwner" | "generic";

export class WalletSignInError extends Error {
  readonly reason: SignInFailure;

  constructor(reason: SignInFailure, message: string) {
    super(message);
    this.name = "WalletSignInError";
    this.reason = reason;
  }
}

const toHex = (bytes: Uint8Array) => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

/** Kept for the vault-create dialog, which talks to window.ethereum directly. */
export const hasWallet = (kind: WalletKind) =>
  kind === "evm" ? Boolean(window.ethereum) : Boolean(window.phantom?.solana ?? window.solana) || discoveredWallets().some((w) => w.kind === "solana");

/** Map failures (EIP-1193 code 4001, wallet "User rejected", server auth errors) to plain language. */
function explain(err: unknown): WalletSignInError {
  if (err instanceof WalletSignInError) return err;
  if (err instanceof ApiError) {
    if (err.code === "setup_code_required" || /setup code/i.test(err.original)) return new WalletSignInError("wrongCode", tNow("auth.walletErrors.wrongCode"));
    if (/not an owner/i.test(err.original)) return new WalletSignInError("notOwner", tNow("auth.walletErrors.notOwner"));
    if (err.code === "wrong_password") return new WalletSignInError("wrongPassword", tNow("auth.vault.wrongPassword"));
    if (err.status === 429) return new WalletSignInError("generic", tNow("auth.vault.tooManyAttempts"));
    if (/^challenge/i.test(err.original)) return new WalletSignInError("generic", tNow("auth.walletErrors.expired"));
    return new WalletSignInError("generic", err.message);
  }
  const e = err as { code?: number; message?: string } | undefined;
  if (e?.code === 4001 || /reject|denied|cancel|declin|user closed/i.test(e?.message ?? ""))
    return new WalletSignInError("rejected", tNow("auth.walletErrors.rejected"));
  if (e?.code === -32002) return new WalletSignInError("pending", tNow("auth.walletErrors.pending"));
  return new WalletSignInError(
    "generic",
    err instanceof Error && err.message ? tNow("auth.walletErrors.walletSaid", { text: err.message }) : tNow("auth.walletErrors.generic"),
  );
}

/** Sign-in and linking share the connect-and-sign code; only the challenge endpoint differs. */
type Purpose = "signin" | "link";
const CHALLENGE_PATH: Record<Purpose, string> = { signin: "/auth/challenge", link: "/auth/link/challenge" };

/** Linking sends the master password with it: the server checks it before the wallet is asked to sign. */
async function requestChallenge(purpose: Purpose, kind: WalletKind, address: string, password?: string): Promise<Challenge> {
  return api.post<Challenge>(CHALLENGE_PATH[purpose], { kind, address, ...(password && { password }) });
}

type Signed = { address: string; challenge: Challenge; signature: string };

async function signWithEvm(wallet: EvmWallet, purpose: Purpose, password?: string): Promise<Signed> {
  const eth = wallet.provider;
  // Linking adds a second wallet, so let the owner pick the account instead of reusing the connected one.
  if (purpose === "link") {
    await eth.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] }).catch((err: unknown) => {
      if ((err as { code?: number }).code !== -32601) throw err;
    });
  }
  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  const address = accounts[0];
  if (!address) throw new WalletSignInError("noAccount", tNow("auth.walletErrors.noAccount"));
  const challenge = await requestChallenge(purpose, "evm", address, password);
  const hexMessage = toHex(new TextEncoder().encode(challenge.message));
  const signature = (await eth.request({ method: "personal_sign", params: [hexMessage, address] })) as string;
  return { address, challenge, signature };
}

async function signWithSolana(wallet: SolanaWallet, purpose: Purpose, password?: string): Promise<Signed> {
  const session = await wallet.connect({ fresh: purpose === "link" });
  if (!session) throw new WalletSignInError("noAccount", tNow("auth.walletErrors.noAccount"));
  const challenge = await requestChallenge(purpose, "solana", session.address, password);
  const signature = await session.signMessage(new TextEncoder().encode(challenge.message));
  return { address: session.address, challenge, signature: base58Encode(signature) };
}

const signWith = (wallet: DiscoveredWallet, purpose: Purpose, password?: string) =>
  wallet.kind === "evm" ? signWithEvm(wallet, purpose, password) : signWithSolana(wallet, purpose, password);

/** Challenge, sign in the chosen wallet, verify. `setupCode` is only needed for the very first (owner) sign-in. */
export function useWalletSignIn() {
  const qc = useQueryClient();
  return useMutation<void, WalletSignInError, { wallet: DiscoveredWallet; setupCode?: string }>({
    meta: { silent: true },
    mutationFn: async ({ wallet, setupCode }) => {
      try {
        const { address, challenge, signature } = await signWith(wallet, "signin");
        await api.post("/auth/verify", { kind: wallet.kind, address, message: challenge.message, signature, ...(setupCode && { setupCode }) });
      } catch (err) {
        throw explain(err);
      }
    },
    onSuccess: (_data, { wallet }) => {
      rememberWallet(wallet);
      react("hello");
      forgetAllButSession(qc);
      return qc.invalidateQueries({ queryKey: qk.session });
    },
  });
}

/** Owner session adds another sign-in wallet: the new wallet signs a link challenge. Resolves to the updated list. */
export function useLinkWallet() {
  const qc = useQueryClient();
  return useMutation<AuthAdmin[], WalletSignInError, { wallet: DiscoveredWallet; password: string }>({
    meta: { silent: true },
    // The variables hold the password: not kept once the panel is closed.
    gcTime: 0,
    mutationFn: async ({ wallet, password }) => {
      try {
        const { address, challenge, signature } = await signWith(wallet, "link", password);
        return await api.post<AuthAdmin[]>("/auth/link/verify", { kind: wallet.kind, address, message: challenge.message, signature });
      } catch (err) {
        throw explain(err);
      }
    },
    onSuccess: (list) => qc.setQueryData(SIGN_IN_WALLETS_KEY, list),
  });
}
