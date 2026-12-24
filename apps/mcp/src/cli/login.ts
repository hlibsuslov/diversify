import { DeviceLoginResult, DeviceLoginStarted, Whoami } from "@diversify/shared";
import { cliUserAgent, createClient, DiversifyApiError } from "../client.ts";
import { z } from "zod";
import { checkWritable, saveCredential, savedSession, type ConfigFiles } from "./credentials.ts";
import { CliError, EXIT } from "./exit.ts";

export interface PanelLogin {
  userCode: string;
  /** The panel's page with the code filled in. */
  url: string;
  /** Until when the code can be confirmed. */
  expiresAt: string;
}

/**
 * Signs this terminal in as the owner: `show` gets the code, the owner confirms it in the panel with the master password, and the
 * session is saved. `cancelled` ends the wait.
 */
export async function loginInPanel(o: {
  baseUrl: string;
  name: string;
  files: ConfigFiles;
  /** The name to save it under. */
  profile: string | null;
  fetch?: typeof fetch | undefined;
  show: (login: PanelLogin) => void;
  wait: (ms: number) => Promise<void>;
  cancelled?: () => boolean;
}): Promise<{ address: string; expiresAt: string }> {
  const api = createClient({ baseUrl: o.baseUrl, userAgent: cliUserAgent() }, o.fetch);
  checkWritable(o.files);
  const end = (session: string) =>
    createClient({ baseUrl: o.baseUrl, session, userAgent: cliUserAgent() }, o.fetch)
      .post("/api/auth/logout", {}, z.unknown())
      .catch(() => {});
  let started: DeviceLoginStarted;
  try {
    started = await api.post("/api/auth/device/start", { name: o.name.slice(0, 100) }, DeviceLoginStarted);
  } catch (error) {
    if (error instanceof DiversifyApiError && error.status === 404)
      throw new CliError(
        EXIT.failed,
        "server_too_old",
        "This engine is older than this command and can't sign a terminal in.",
        "Update the engine, or sign in with an API key.",
      );
    throw error;
  }
  o.show({ userCode: started.userCode, url: `${o.baseUrl}/settings/account#terminal=${started.userCode}`, expiresAt: started.expiresAt });
  const until = Date.parse(started.expiresAt);
  let lost = false;
  while (Date.now() < until) {
    await o.wait(started.intervalSeconds * 1000);
    if (o.cancelled?.()) throw new CliError(EXIT.interrupted, "cancelled", "Sign-in cancelled.");
    let answer: DeviceLoginResult;
    try {
      answer = await api.post("/api/auth/device/token", { deviceCode: started.deviceCode }, DeviceLoginResult);
    } catch (error) {
      // The engine restarting or a slow answer: ask again until the code expires.
      if (error instanceof DiversifyApiError && error.retryable) {
        lost ||= error.sent !== false;
        continue;
      }
      throw error;
    }
    if (answer.status === "approved") {
      const former = savedSession(o.files, o.baseUrl, o.profile);
      try {
        saveCredential(o.files, o.baseUrl, { kind: "session", token: answer.token, address: answer.address, expiresAt: answer.expiresAt }, o.profile);
      } catch (error) {
        await end(answer.token);
        throw error;
      }
      // The one it replaces would stay open with nobody to end it.
      if (former) await end(former);
      return { address: answer.address, expiresAt: answer.expiresAt };
    }
    if (answer.status === "expired") break;
  }
  throw new CliError(
    EXIT.access,
    "login_expired",
    lost ? "The code is no longer valid. If you confirmed it, its session is open and the answer was lost." : "The code expired before it was confirmed.",
    lost ? "End it in the panel (Settings > Account), then sign in again." : "Run diversify login again.",
  );
}

/** Signs this terminal in with an API key: checked with the engine before it is saved. */
export async function loginWithKey(o: {
  baseUrl: string;
  key: string;
  files: ConfigFiles;
  profile: string | null;
  fetch?: typeof fetch | undefined;
}): Promise<{ scope: string }> {
  const key = o.key.trim();
  if (!/^[\x21-\x7e]+$/.test(key)) throw new CliError(EXIT.usage, "invalid_key", "That is not an API key. Copy it again, in one piece.");
  const who = await createClient({ baseUrl: o.baseUrl, apiKey: key, userAgent: cliUserAgent() }, o.fetch).get("/api/whoami", Whoami);
  saveCredential(o.files, o.baseUrl, { kind: "key", key }, o.profile);
  return { scope: who.scope };
}
