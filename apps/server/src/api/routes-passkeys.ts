import { PasswordConfirm, VaultStatus } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { PasskeyError, Passkeys } from "../vault/passkeys.ts";
import { HttpError, requireAdmin, type ZodApi } from "./request.ts";
import { vaultStatus } from "./vault-status.ts";

/**
 * Vault unlock with a device-bound passkey (docs/adr/0001-passkey-unlock.md). Everything is under /api/vault/,
 * which OWNER_ONLY keeps away from API keys. Registration re-checks the master password.
 */

const b64 = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[A-Za-z0-9_-]+$/);
const Assertion = z.object({ clientDataJSON: b64, authenticatorData: b64, signature: b64, prf: b64 });
const PasskeyView = z.object({
  id: z.string(),
  name: z.string(),
  rpId: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  usableHere: z.boolean(),
});
const PasskeyList = z.array(PasskeyView);
const Descriptor = z.object({ id: z.string(), transports: z.array(z.string()) });

const optionsLimit = { rateLimit: { max: 20, timeWindow: "1 minute" } };
const sensitive = { rateLimit: { max: 5, timeWindow: "1 minute" } };

export function registerPasskeyRoutes(r: ZodApi, app: App, audit: (req: FastifyRequest, message: string, data?: Record<string, unknown>) => void): void {
  const passkeys = new Passkeys(app.store, app.vault);
  const by = (req: FastifyRequest) => `${req.principal?.kind}:${req.principal?.address ?? ""}`;
  const origin = (req: FastifyRequest) => req.headers.origin;
  /** Browsers send no Origin on same-origin GETs: the host name comes from Host then (already checked against Origin on writes). */
  const host = (req: FastifyRequest): string | null => {
    try {
      return new URL(req.headers.origin ?? `http://${req.headers.host}`).hostname;
    } catch {
      return null;
    }
  };

  /** Passkey refusals become HTTP errors; failed attempts are audited (ids only). */
  const guarded = <T>(req: FastifyRequest, denied: string, fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof PasskeyError) {
        if (err.status === 401) audit(req, denied, { reason: err.code });
        throw new HttpError(err.status, err.code, err.message);
      }
      throw err;
    }
  };

  r.get("/api/vault/passkeys", { schema: { response: { 200: PasskeyList } } }, async (req) => {
    requireAdmin(req);
    return passkeys.list(host(req));
  });

  r.post(
    "/api/vault/passkeys/register/options",
    {
      config: sensitive,
      schema: {
        body: PasswordConfirm,
        response: {
          200: z.object({
            rpId: z.string(),
            challenge: z.string(),
            assertChallenge: z.string(),
            prfSalt: z.string(),
            userId: z.string(),
            algs: z.array(z.number()),
            excludeCredentials: z.array(Descriptor),
          }),
        },
      },
    },
    async (req) => {
      requireAdmin(req);
      await app.passwords.check(
        req,
        () => app.vault.verifyPassword(req.body.password),
        (err) => {
          audit(req, "Passkey registration refused: wrong password");
          return new HttpError(401, "wrong_password", (err as Error).message);
        },
      );
      return guarded(req, "Passkey registration refused", () => passkeys.registrationOptions(by(req), origin(req)));
    },
  );

  r.post(
    "/api/vault/passkeys/register",
    {
      config: sensitive,
      schema: {
        body: z.object({
          name: z.string().trim().min(1).max(64),
          credentialId: b64,
          clientDataJSON: b64,
          attestationObject: b64,
          transports: z.array(z.string().max(32)).max(8).default([]),
          assertion: Assertion,
        }),
        response: { 200: PasskeyList },
      },
    },
    async (req) => {
      requireAdmin(req);
      const added = guarded(req, "Passkey registration refused", () => passkeys.register(by(req), origin(req), req.body));
      audit(req, "Passkey added for vault unlock", { passkey: added.name, credentialId: added.id, rpId: added.rpId });
      return passkeys.list(host(req));
    },
  );

  r.post(
    "/api/vault/passkeys/unlock/options",
    {
      config: optionsLimit,
      schema: {
        response: { 200: z.object({ rpId: z.string(), challenge: z.string(), credentials: z.array(Descriptor.extend({ prfSalt: z.string() })) }) },
      },
    },
    async (req) => {
      requireAdmin(req);
      return guarded(req, "Passkey unlock refused", () => passkeys.unlockOptions(by(req), origin(req)));
    },
  );

  r.post(
    "/api/vault/passkeys/unlock",
    { config: sensitive, schema: { body: Assertion.extend({ credentialId: b64 }), response: { 200: VaultStatus } } },
    async (req) => {
      requireAdmin(req);
      const name = guarded(req, "Failed passkey unlock attempt", () => passkeys.unlock(by(req), origin(req), req.body));
      audit(req, "Vault unlocked with a passkey", { passkey: name });
      return vaultStatus(app);
    },
  );

  r.delete("/api/vault/passkeys/:id", { schema: { params: z.object({ id: b64 }), response: { 200: PasskeyList } } }, async (req) => {
    requireAdmin(req);
    const removed = guarded(req, "Passkey removal refused", () => passkeys.remove(req.params.id));
    audit(req, "Passkey removed", { passkey: removed.name, credentialId: removed.id });
    return passkeys.list(host(req));
  });
}
