import {
  DeviceLoginApprove,
  DeviceLoginCode,
  DeviceLoginPoll,
  DeviceLoginRequest,
  DeviceLoginResult,
  DeviceLoginStart,
  DeviceLoginStarted,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { DeviceLogins, GrantedKey } from "./device-login.ts";
import { checkedBounds, confirmGrant, issueKey } from "./key-issue.ts";
import { confirmMasterPassword } from "./password-gate.ts";
import { HttpError, walletSession, type ZodApi } from "./request.ts";

const Ok = z.object({ ok: z.literal(true) });
const authLimit = { rateLimit: { max: 20, timeWindow: "1 minute" } };

/** The key a terminal was given, made when it comes for it. What bounded it may be gone by then: no key, and the terminal asks again. */
function pairedKey(app: App, granted: GrantedKey, about: { by: string; ip: string; via: string; client: string }): DeviceLoginResult {
  try {
    const key = issueKey(app, { ...granted, bounds: checkedBounds(app, granted.bounds) }, about);
    return { status: "approved_key", key: key.secret, keyId: key.id, name: key.name, scope: key.scope };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    app.bus.log("warn", "auth.audit", `API key '${granted.name}' was not given to the terminal: ${err.message}`, about);
    return { status: "expired" };
  }
}

/** Letting a terminal in: `diversify login` gets the owner's session, `diversify connect` an API key (docs/design/connect.md). */
export function registerDeviceRoutes(r: ZodApi, app: App, devices: DeviceLogins): void {
  const unknownCode = () => new HttpError(404, "unknown_code", "That code is wrong or has expired: run the command in the terminal again");

  r.post("/api/auth/device/start", { config: authLimit, schema: { body: DeviceLoginStart, response: { 200: DeviceLoginStarted } } }, async (req) => {
    if (app.auth.mode === "none") throw new HttpError(409, "no_sign_in", "This engine runs without sign-in: there is nothing to log in to");
    if (app.auth.setupRequired()) throw new HttpError(409, "setup_required", "This engine has no owner yet: sign in to the panel first");
    const { name, grant = "session", scope } = req.body;
    if (scope && grant !== "key") throw new HttpError(400, "bad_request", "Only a key has a scope: ask for the grant 'key'");
    return devices.start(name, req.ip, { grant, scope });
  });

  r.post(
    "/api/auth/device/token",
    // A terminal asks every 2 seconds.
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } }, schema: { body: DeviceLoginPoll, response: { 200: DeviceLoginResult } } },
    async (req) => {
      const taken = devices.take(req.body.deviceCode);
      if (taken.status !== "approved") return taken;
      const { kind, address } = taken.by;
      // Removed from the owners since they confirmed: nothing to let in.
      if ((kind !== "evm" && kind !== "solana") || !address || !app.auth.admins().some((a) => a.kind === kind && a.address === address))
        return { status: "expired" as const };
      if (taken.key) return pairedKey(app, taken.key, { by: address, ip: req.ip, via: "pairing", client: taken.name });
      const { token, expiresAt } = app.auth.open({ kind, address }, req.headers["user-agent"]);
      app.bus.log("warn", "auth.audit", "A terminal signed in as the owner", { by: address, name: taken.name, ip: req.ip });
      return { status: "approved" as const, token, address, expiresAt };
    },
  );

  // The code goes in the body, not the address: it stays out of access logs.
  r.post("/api/auth/device/lookup", { config: authLimit, schema: { body: DeviceLoginCode, response: { 200: DeviceLoginRequest } } }, async (req) => {
    walletSession(req);
    const found = devices.request(req.body.userCode);
    if (!found) throw unknownCode();
    return found;
  });

  r.post("/api/auth/device/approve", { config: authLimit, schema: { body: DeviceLoginApprove, response: { 200: Ok } } }, async (req) => {
    const owner = walletSession(req);
    const { userCode, password, key } = req.body;
    const asked = devices.request(userCode);
    if (!asked) throw unknownCode();
    if ((asked.grant === "key") !== (key !== undefined))
      throw new HttpError(
        409,
        "wrong_grant",
        asked.grant === "key" ? "This terminal asks for an API key, not to sign in" : "This terminal asks to sign in, not for an API key",
      );
    if (key) {
      checkedBounds(app, key.bounds ?? {});
      await confirmGrant(app, req, key.scope, password, "give a terminal a full API key");
    } else await confirmMasterPassword(app, req, password, "let a terminal in");
    if (!devices.approve(userCode, owner, key ? { name: key.name, scope: key.scope, bounds: checkedBounds(app, key.bounds ?? {}) } : null)) throw unknownCode();
    return { ok: true as const };
  });
}
