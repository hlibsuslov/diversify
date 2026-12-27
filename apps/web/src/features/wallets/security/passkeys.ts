import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { VaultStatus } from "@diversify/shared";
import { appOpens } from "@/hooks/use-vault";
import { api } from "@/lib/api";
import { qk } from "@/lib/query-keys";
import { tNow } from "@/lib/i18n";

/**
 * Vault unlock with a device-bound passkey (WebAuthn + PRF). The server picks the RP ID from this page's host,
 * checks every signature and opens the wrapped master key; see docs/adr/0001-passkey-unlock.md.
 */

export interface Passkey {
  id: string;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
  usableHere: boolean;
}

interface Descriptor {
  id: string;
  transports: string[];
}

interface RegisterOptions {
  rpId: string;
  challenge: string;
  assertChallenge: string;
  prfSalt: string;
  userId: string;
  algs: number[];
  excludeCredentials: Descriptor[];
}

interface UnlockOptions {
  rpId: string;
  challenge: string;
  credentials: (Descriptor & { prfSalt: string })[];
}

/** Thrown for browser-side failures, with a message ready to show. */
export class PasskeyClientError extends Error {}

const passkeysKey = [...qk.vault, "passkeys"] as const;

// ---------------- base64url <-> bytes ----------------

function toBytes(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(
    s
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(s.length / 4) * 4, "="),
  );
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toB64url(buf: ArrayBuffer | ArrayBufferView): string {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const descriptor = (d: Descriptor): PublicKeyCredentialDescriptor => ({
  type: "public-key",
  id: toBytes(d.id),
  transports: d.transports as AuthenticatorTransport[],
});

// ---------------- browser support ----------------

/** WebAuthn needs a secure context and a host name (not an IP address). PRF support is only known after a ceremony. */
export function passkeysSupported(): boolean {
  const host = window.location.hostname;
  return window.isSecureContext && typeof window.PublicKeyCredential === "function" && !/^[\d.]+$|:/.test(host);
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer | ArrayBufferView } } };

function prfOutput(cred: PublicKeyCredential): string {
  const first = (cred.getClientExtensionResults() as PrfResults).prf?.results?.first;
  if (!first) throw new PasskeyClientError(tNow("security.passkeys.noPrf"));
  return toB64url(first);
}

/** Maps the browser's DOMExceptions to messages; cancelled ceremonies are the common case. */
async function ceremony<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof PasskeyClientError) throw err;
    if (err instanceof DOMException) {
      if (err.name === "NotAllowedError" || err.name === "AbortError") throw new PasskeyClientError(tNow("security.passkeys.cancelled"));
      if (err.name === "InvalidStateError") throw new PasskeyClientError(tNow("security.passkeys.alreadyRegistered"));
      if (err.name === "SecurityError") throw new PasskeyClientError(tNow("security.passkeys.unsupported"));
    }
    throw err;
  }
}

async function getAssertion(rpId: string, challenge: string, credentials: Descriptor[], salts: Record<string, string>) {
  const cred = (await navigator.credentials.get({
    publicKey: {
      rpId,
      challenge: toBytes(challenge),
      allowCredentials: credentials.map(descriptor),
      userVerification: "required",
      timeout: 120_000,
      extensions: {
        prf: { evalByCredential: Object.fromEntries(Object.entries(salts).map(([id, salt]) => [id, { first: toBytes(salt) }])) },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new PasskeyClientError(tNow("security.passkeys.cancelled"));
  const r = cred.response as AuthenticatorAssertionResponse;
  return {
    credentialId: cred.id,
    clientDataJSON: toB64url(r.clientDataJSON),
    authenticatorData: toB64url(r.authenticatorData),
    signature: toB64url(r.signature),
    prf: prfOutput(cred),
  };
}

async function registerPasskey(name: string, password: string): Promise<Passkey[]> {
  const o = await api.post<RegisterOptions>("/vault/passkeys/register/options", { password });
  return ceremony(async () => {
    const cred = (await navigator.credentials.create({
      publicKey: {
        rp: { id: o.rpId, name: "Diversify" },
        user: { id: toBytes(o.userId), name: `diversify-vault@${o.rpId}`, displayName: "diversify vault" },
        challenge: toBytes(o.challenge),
        pubKeyCredParams: o.algs.map((alg) => ({ type: "public-key" as const, alg })),
        excludeCredentials: o.excludeCredentials.map(descriptor),
        authenticatorSelection: { userVerification: "required", residentKey: "discouraged" },
        attestation: "none",
        timeout: 120_000,
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new PasskeyClientError(tNow("security.passkeys.cancelled"));
    if ((cred.getClientExtensionResults() as PrfResults).prf?.enabled === false) throw new PasskeyClientError(tNow("security.passkeys.noPrf"));
    const r = cred.response as AuthenticatorAttestationResponse;
    const transports = typeof r.getTransports === "function" ? r.getTransports() : [];
    // Second touch: get() with the PRF salt gives the secret that wraps the master key.
    const { credentialId: _, ...assertion } = await getAssertion(o.rpId, o.assertChallenge, [{ id: cred.id, transports }], { [cred.id]: o.prfSalt });
    return api.post<Passkey[]>("/vault/passkeys/register", {
      name,
      credentialId: cred.id,
      clientDataJSON: toB64url(r.clientDataJSON),
      attestationObject: toB64url(r.attestationObject),
      transports,
      assertion,
    });
  });
}

async function unlockWithPasskey(): Promise<VaultStatus> {
  const o = await api.post<UnlockOptions>("/vault/passkeys/unlock/options");
  const assertion = await ceremony(() => getAssertion(o.rpId, o.challenge, o.credentials, Object.fromEntries(o.credentials.map((c) => [c.id, c.prfSalt]))));
  return api.post<VaultStatus>("/vault/passkeys/unlock", assertion);
}

// ---------------- hooks ----------------

export function usePasskeys(enabled = true) {
  return useQuery({ queryKey: passkeysKey, queryFn: () => api.get<Passkey[]>("/vault/passkeys"), enabled, staleTime: 30_000 });
}

export function useRegisterPasskey() {
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true, answers: "nod" },
    gcTime: 0,
    mutationFn: (v: { name: string; password: string }) => registerPasskey(v.name, v.password),
    onSuccess: (list) => qc.setQueryData(passkeysKey, list),
  });
}

export function useRemovePasskey() {
  const qc = useQueryClient();
  return useMutation({
    meta: { answers: "shrug" },
    mutationFn: (id: string) => api.delete<Passkey[]>(`/vault/passkeys/${id}`),
    onSuccess: (list) => qc.setQueryData(passkeysKey, list),
  });
}

export function useUnlockWithPasskey() {
  const qc = useQueryClient();
  return useMutation({ meta: { silent: true }, mutationFn: unlockWithPasskey, onSuccess: () => appOpens(qc) });
}
