import { PasswordConfirm, TelegramPatch, TelegramSetup, TelegramSetupResult, TelegramStatus } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { TelegramApiError } from "../notify/telegram.ts";
import { VaultError, VaultLockedError } from "../vault/vault.ts";
import { HttpError, requireAdmin, type ZodApi } from "./http.ts";

const Ok = z.object({ ok: z.literal(true) });
/** Token checks and test sends reach Telegram: a few a minute is plenty. */
const limited = { rateLimit: { max: 5, timeWindow: "1 minute" } };

/** Integrations configured from the admin panel. The bot token is write-only: no response ever carries it. */
export function registerIntegrationRoutes(r: ZodApi, app: App): void {
  /** A stolen session must not hand the bot to another account: every bind link needs the master password. */
  const confirmBind = (req: FastifyRequest, password: string): Promise<void> =>
    app.passwords.check(
      req,
      () => app.vault.verifyPassword(password),
      (err) => {
        app.bus.log("warn", "auth.refused", "Refused to bind Telegram: wrong master password", { by: req.principal?.address ?? null, ip: req.ip });
        return new HttpError(401, "wrong_password", errorMessage(err));
      },
    );

  r.get("/api/integrations/telegram", { schema: { response: { 200: TelegramStatus } } }, async (req) => {
    requireAdmin(req);
    return app.telegram.status();
  });

  /** Owner-only (OWNER_ONLY in http.ts): the response carries the one-time bind code. */
  r.put("/api/integrations/telegram", { config: limited, schema: { body: TelegramSetup, response: { 200: TelegramSetupResult } } }, async (req) => {
    requireAdmin(req);
    if (!app.vault.unlocked) throw new VaultLockedError();
    const { password, ...input } = req.body;
    await confirmBind(req, password);
    try {
      return await app.telegram.setup(input);
    } catch (err) {
      if (err instanceof TelegramApiError) {
        if (err.code === 401 || err.code === 404) throw new HttpError(400, "bad_token", "Telegram rejected this token. Copy it again from @BotFather.");
        throw new HttpError(502, "telegram_error", "Telegram did not accept the request. Try again in a minute.");
      }
      if (err instanceof VaultError) throw new HttpError(401, "wrong_password", err.message);
      if (!(err instanceof VaultLockedError)) {
        throw new HttpError(502, "telegram_unreachable", "Could not reach Telegram to check the token.");
      }
      throw err;
    }
  });

  /** New one-time bind link; the current binding stays until the link is used. Owner-only like every integrations write. */
  r.post("/api/integrations/telegram/rebind", { config: limited, schema: { body: PasswordConfirm, response: { 200: TelegramSetupResult } } }, async (req) => {
    requireAdmin(req);
    if (!app.telegram.config()) throw new HttpError(409, "not_configured", "Set up the Telegram bot first");
    await confirmBind(req, req.body.password);
    const res = app.telegram.rebind();
    app.bus.log("warn", "telegram.audit", "Telegram bind link issued", {
      by: req.principal?.address ?? req.principal?.kind ?? "unknown",
      ip: req.ip,
      expiresAt: res.bind.expiresAt,
    });
    return res;
  });

  r.patch("/api/integrations/telegram", { schema: { body: TelegramPatch, response: { 200: TelegramStatus } } }, async (req) => {
    requireAdmin(req);
    if (!app.telegram.config()) throw new HttpError(409, "not_configured", "Set up the Telegram bot first");
    return app.telegram.patch(req.body);
  });

  r.delete("/api/integrations/telegram", { schema: { response: { 200: TelegramStatus } } }, async (req) => {
    requireAdmin(req);
    return app.telegram.remove();
  });

  r.post("/api/integrations/telegram/test", { config: limited, schema: { response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    if (!app.telegram.config()) throw new HttpError(409, "not_configured", "Set up the Telegram bot first");
    if (!app.telegram.status().boundUserId) throw new HttpError(409, "not_bound", "Bind the bot first: open the bind link from the panel in Telegram");
    try {
      await app.telegram.sendTest();
    } catch (err) {
      if (err instanceof Error && err.message === "Vault is locked") throw new HttpError(423, "vault_locked", "Unlock the vault first");
      throw new HttpError(
        502,
        "telegram_error",
        err instanceof TelegramApiError && err.code === 403
          ? "The owner blocked the bot. Open it and press Start."
          : "Telegram did not accept the test message",
      );
    }
    return { ok: true as const };
  });
}
