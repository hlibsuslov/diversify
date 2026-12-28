import {
  OwnerQuestion,
  OwnerQuestionCreate,
  PasswordConfirm,
  TelegramAvatarSet,
  TelegramPatch,
  TelegramProfile,
  TelegramSetup,
  TelegramSetupResult,
  TelegramStatus,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { TelegramApiError } from "../notify/telegram.ts";
import { VaultError, VaultLockedError } from "../vault/vault.ts";
import { HttpError, requireAdmin, type ZodApi } from "./request.ts";

const Ok = z.object({ ok: z.literal(true) });
/** Token checks and test sends reach Telegram: a few a minute is plenty. */
const limited = { rateLimit: { max: 5, timeWindow: "1 minute" } };

const ASK_REFUSED = {
  not_bound: ["telegram_not_bound", "The owner has no Telegram bot connected", "Ask the owner in this conversation instead."],
  too_many_open: ["too_many_questions", "Three questions of this key already wait for the owner", "Wait for an answer, or until one expires."],
  too_many_today: ["too_many_questions", "This key has asked the owner 20 questions in 24 hours", "Ask the owner in this conversation instead."],
} as const;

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

  /** A call about the bot itself, with Telegram's refusal said in the panel's words. */
  const ofBot = async <T>(call: () => Promise<T>): Promise<T> => {
    if (!app.telegram.config()) throw new HttpError(409, "not_configured", "Set up the Telegram bot first");
    if (!app.vault.unlocked) throw new VaultLockedError();
    try {
      return await call();
    } catch (err) {
      if (err instanceof TelegramApiError && err.code === 429)
        throw new HttpError(429, "telegram_limit", "Telegram limits how often this changes. Try again later.");
      throw new HttpError(502, "telegram_error", "Telegram did not accept the request. Try again in a minute.");
    }
  };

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

  r.put("/api/integrations/telegram/avatar", { config: limited, schema: { body: TelegramAvatarSet, response: { 200: TelegramStatus } } }, async (req) => {
    requireAdmin(req);
    return ofBot(() => app.telegram.setAvatar(req.body.avatar, req.body.background));
  });

  r.delete("/api/integrations/telegram/avatar", { config: limited, schema: { response: { 200: TelegramStatus } } }, async (req) => {
    requireAdmin(req);
    return ofBot(() => app.telegram.removeAvatar());
  });

  r.get("/api/integrations/telegram/profile", { schema: { response: { 200: TelegramProfile } } }, async (req) => {
    requireAdmin(req);
    return ofBot(() => app.telegram.profile());
  });

  r.put("/api/integrations/telegram/profile", { config: limited, schema: { body: TelegramProfile, response: { 200: TelegramProfile } } }, async (req) => {
    requireAdmin(req);
    return ofBot(() => app.telegram.setProfile(req.body));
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

  /** An agent asks the owner in Telegram. The answer is for the agent to read: no route of this server acts on it. */
  r.post(
    "/api/owner-questions",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, schema: { body: OwnerQuestionCreate, response: { 200: OwnerQuestion } } },
    async (req) => {
      const p = req.principal;
      if (p?.kind !== "apikey" || !p.keyId) throw new HttpError(403, "api_key_only", "Only an agent with an API key asks the owner");
      let q: Awaited<ReturnType<typeof app.telegram.askOwner>>;
      try {
        q = await app.telegram.askOwner({ id: p.keyId, name: p.keyName ?? "?" }, req.body);
      } catch {
        throw new HttpError(
          502,
          "telegram_error",
          "Telegram did not take the question, so the owner may not have seen it",
          "Ask the owner in this conversation instead.",
        );
      }
      if (typeof q !== "string") return q;
      const [code, message, nextAction] = ASK_REFUSED[q];
      throw new HttpError(409, code, message, nextAction);
    },
  );

  r.get("/api/owner-questions/:id", { schema: { params: z.object({ id: z.string() }), response: { 200: OwnerQuestion } } }, async (req) => {
    const q = app.telegram.questions.get(req.params.id, new Date());
    // Another key's question is not this one's business, nor is that it exists.
    if (!q || (req.principal?.kind === "apikey" && req.principal.keyId !== q.keyId)) throw new HttpError(404, "not_found", "No question with this id");
    return q;
  });
}
