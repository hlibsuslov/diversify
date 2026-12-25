import {
  DeviceLoginApprove,
  DeviceLoginCode,
  DeviceLoginPoll,
  DeviceLoginRequest,
  DeviceLoginResult,
  DeviceLoginStart,
  DeviceLoginStarted,
  DOOR_HEADER,
  HostedInvite,
  HostedInvited,
  hostedClient,
  PublicDoor,
  publicMcpUrl,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import type { DeviceLogins, GrantedKey } from "./device-login.ts";
import { confirmGrant, grantBounds, issueKey } from "./key-issue.ts";
import { confirmMasterPassword, limitKey } from "./password-gate.ts";
import { HttpError, noSignIn, requireOwner, walletSession, type ZodApi } from "./request.ts";

const Ok = z.object({ ok: z.literal(true) });
const authLimit = { rateLimit: { max: 20, timeWindow: "1 minute" } };

/** The key a terminal or a hosted app was given, made when it comes for it. What bounded it may be gone by then: no key, and it asks again. */
function pairedKey(app: App, granted: GrantedKey, about: { by: string; ip: string; via: string; client: string }): DeviceLoginResult {
  try {
    const key = issueKey(app, { ...granted, bounds: grantBounds(app, granted, granted.bounds) }, about);
    return { status: "approved_key", key: key.secret, keyId: key.id, name: key.name, scope: key.scope, expiresAt: key.bounds.expiresAt };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    const why = err.message;
    app.bus.log(
      "warn",
      "auth.audit",
      granted.remote ? `API key '${granted.name}' was not given to the app: ${why}` : `API key '${granted.name}' was not given to the terminal: ${why}`,
      about,
    );
    return { status: "expired" };
  }
}

/** Letting a terminal in: `diversify login` gets the owner's session, `diversify connect` an API key (docs/design/connect.md). */
export function registerDeviceRoutes(r: ZodApi, app: App, devices: DeviceLogins): void {
  const unknownCode = () => new HttpError(404, "unknown_code", "That code is wrong or has expired: run the command in the terminal again");

  r.post("/api/auth/device/start", { config: authLimit, schema: { body: DeviceLoginStart, response: { 200: DeviceLoginStarted } } }, async (req) => {
    if (app.auth.mode === "none") throw noSignIn();
    if (app.auth.setupRequired()) throw new HttpError(409, "setup_required", "This engine has no owner yet: sign in to the panel first");
    const { name, grant = "session", scope } = req.body;
    if (scope && grant !== "key") throw new HttpError(400, "bad_request", "Only a key has a scope: ask for the grant 'key'");
    return devices.start(name, req.ip, { grant, scope });
  });

  r.post(
    "/api/auth/device/token",
    // A terminal asks every 2 seconds. The public door has a count of its own and holds strangers back itself (oauth.ts, 10 a second): on one
    // machine they would otherwise use up the terminals' share, or lock the owner's app out.
    {
      config: {
        rateLimit: {
          max: (req: FastifyRequest) => (req.headers[DOOR_HEADER] === undefined ? 60 : 900),
          timeWindow: "1 minute",
          keyGenerator: (req: FastifyRequest) => (req.headers[DOOR_HEADER] === undefined ? limitKey(req) : "door"),
        },
      },
      schema: { body: DeviceLoginPoll, response: { 200: DeviceLoginResult } },
    },
    async (req) => {
      const taken = devices.take(req.body.deviceCode, req.body.client);
      if (taken.status !== "approved") return taken;
      const { kind, address } = taken.by;
      // Removed from the owners since they confirmed: nothing to let in.
      if ((kind !== "evm" && kind !== "solana") || !address || !app.auth.admins().some((a) => a.kind === kind && a.address === address))
        return { status: "expired" as const };
      if (taken.key) return pairedKey(app, taken.key, { by: address, ip: req.ip, via: req.body.client ? "internet" : "pairing", client: taken.name });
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
    const grant = key && { name: key.name, scope: key.scope, remote: false };
    if (key && grant) {
      grantBounds(app, grant, key.bounds ?? {});
      await confirmGrant(app, req, grant, password, "give a terminal a full API key");
    } else await confirmMasterPassword(app, req, password, "let a terminal in");
    if (!devices.approve(userCode, owner, grant ? { ...grant, bounds: grantBounds(app, grant, key.bounds ?? {}) } : null)) throw unknownCode();
    return { ok: true as const };
  });

  const door = () => (app.config.publicMcpHost && app.auth.mode === "wallet" ? publicMcpUrl(app.config.publicMcpHost) : null);

  r.get("/api/auth/device/door", { schema: { response: { 200: PublicDoor } } }, async (req) => {
    requireOwner(req, "reading where hosted apps connect");
    return { mcpUrl: door() };
  });

  r.post("/api/auth/device/invite", { config: authLimit, schema: { body: HostedInvite, response: { 200: HostedInvited } } }, async (req) => {
    const owner = walletSession(req);
    const mcpUrl = door();
    if (!mcpUrl)
      throw new HttpError(409, "no_public_door", "Hosted apps can't reach this engine yet", "Set DIVERSIFY_PUBLIC_MCP_HOST and start the public MCP service.");
    const { client, password, key } = req.body;
    const grant = { name: key.name, scope: key.scope, remote: true };
    grantBounds(app, grant, key.bounds);
    await confirmGrant(app, req, grant, password, `let ${hostedClient(client).name} in`);
    return { ...devices.invite(client, owner, req.ip, { ...grant, bounds: grantBounds(app, grant, key.bounds) }), mcpUrl };
  });
}
