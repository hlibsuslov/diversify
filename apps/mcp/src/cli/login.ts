import { type ApiKeyScope, DeviceLoginResult, DeviceLoginStarted, Whoami } from "@diversify/shared";
import { cliUserAgent, createClient, DiversifyApiError, isInsecureRemote } from "../client.ts";
import { safeText } from "../format.ts";
import { z } from "zod";
import { checkWritable, saveCredential, savedSession, type ConfigFiles } from "./credentials.ts";
import { CliError, EXIT } from "./exit.ts";
import { forgetRequest, keepRequest, pendingRequest } from "./pending.ts";

export interface PanelLogin {
  userCode: string;
  /** The panel's page with the code filled in. */
  url: string;
  /** Until when the code can be confirmed. */
  expiresAt: string;
}

/** What asking the owner by a code takes, whatever is asked for. */
interface Asking {
  baseUrl: string;
  name: string;
  files: ConfigFiles;
  /** The name to save it under. */
  profile: string | null;
  fetch?: typeof fetch | undefined;
  show: (login: PanelLogin) => void;
  wait: (ms: number) => Promise<void>;
  cancelled?: () => boolean;
}
type Answer = Extract<DeviceLoginResult, { status: "approved" | "approved_key" }>;

/** Asks the engine for a code. `tooOld`: what to do with an engine that can't. */
async function begin(o: Asking, asks: { grant: "key"; scope: ApiKeyScope } | null, tooOld: string): Promise<DeviceLoginStarted> {
  checkWritable(o.files);
  try {
    return await createClient({ baseUrl: o.baseUrl, userAgent: cliUserAgent() }, o.fetch).post(
      "/api/auth/device/start",
      { name: o.name.slice(0, 100), ...asks },
      DeviceLoginStarted,
    );
  } catch (error) {
    // 400: it knows codes, and not this kind of request.
    if (error instanceof DiversifyApiError && (error.status === 404 || (error.status === 400 && asks)))
      throw new CliError(EXIT.failed, "server_too_old", "This engine is older than this command and can't let a terminal in this way.", tooOld);
    throw error;
  }
}

/**
 * What a person reads while the terminal waits: the code, then where to type it. The link to a loopback address opens only in a browser on
 * the machine this runs on, which over SSH is another one, so it says so.
 */
export function howToConfirm({ userCode, url }: Pick<PanelLogin, "userCode" | "url">, where: string): string {
  const local = !isInsecureRemote(url) && url.startsWith("http:");
  return `Code: ${safeText(userCode, 20)}\n${where} Waiting…\n${local ? "In a browser on this machine:" : "Or open"} ${safeText(url, 500)}\n`;
}

const linkTo = (o: Asking, page: string, userCode: string): string => `${o.baseUrl}${page}=${userCode}`;

/** Waits until the owner confirms the code. Null: `patience` ran out and it can still be confirmed. */
async function collect(
  o: Asking,
  request: Pick<DeviceLoginStarted, "deviceCode" | "expiresAt" | "intervalSeconds">,
  words: { lost: [string, string]; expired: string; cancelled: string },
  patience: number | null = null,
): Promise<Answer | null> {
  const api = createClient({ baseUrl: o.baseUrl, userAgent: cliUserAgent() }, o.fetch);
  const until = Date.parse(request.expiresAt);
  const since = Date.now();
  let waited = 0;
  let lost = false;
  while (Date.now() < until) {
    if (patience !== null && Math.max(waited, Date.now() - since) >= patience) return null;
    await o.wait(request.intervalSeconds * 1000);
    waited += request.intervalSeconds * 1000;
    if (o.cancelled?.()) throw new CliError(EXIT.interrupted, "cancelled", words.cancelled);
    let answer: DeviceLoginResult;
    try {
      answer = await api.post("/api/auth/device/token", { deviceCode: request.deviceCode }, DeviceLoginResult);
    } catch (error) {
      // The engine restarting or a slow answer: ask again until the code expires.
      if (error instanceof DiversifyApiError && error.retryable) {
        lost ||= error.sent !== false;
        continue;
      }
      throw error;
    }
    if (answer.status === "expired") break;
    if (answer.status === "approved" || answer.status === "approved_key") return answer;
  }
  const [message, next] = lost ? words.lost : ["The code expired before it was confirmed.", words.expired];
  throw new CliError(EXIT.access, "login_expired", message, next);
}

const endSession = (o: Asking, session: string) =>
  createClient({ baseUrl: o.baseUrl, session, userAgent: cliUserAgent() }, o.fetch)
    .post("/api/auth/logout", {}, z.unknown())
    .catch(() => {});

const notWhatWasAsked = () => new CliError(EXIT.failed, "protocol", "The engine gave something else than was asked for. Nothing was saved.");

/**
 * Signs this terminal in as the owner: `show` gets the code, the owner confirms it in the panel with the master password, and the
 * session is saved. `cancelled` ends the wait.
 */
export async function loginInPanel(o: Asking): Promise<{ address: string; expiresAt: string }> {
  const started = await begin(o, null, "Update the engine, or sign in with an API key.");
  o.show({ userCode: started.userCode, url: linkTo(o, "/settings/account#terminal", started.userCode), expiresAt: started.expiresAt });
  const answer = await collect(o, started, {
    lost: [
      "The code is no longer valid. If you confirmed it, its session is open and the answer was lost.",
      "End it in the panel (Settings > Account), then sign in again.",
    ],
    expired: "Run diversify login again.",
    cancelled: "Sign-in cancelled.",
  });
  if (answer?.status !== "approved") throw notWhatWasAsked();
  const former = savedSession(o.files, o.baseUrl, o.profile);
  try {
    saveCredential(o.files, o.baseUrl, { kind: "session", token: answer.token, address: answer.address, expiresAt: answer.expiresAt }, o.profile);
  } catch (error) {
    await endSession(o, answer.token);
    throw error;
  }
  // The one it replaces would stay open with nobody to end it.
  if (former) await endSession(o, former);
  return { address: answer.address, expiresAt: answer.expiresAt };
}

/**
 * Asks the owner for an API key by a code and saves it under the profile. It is never shown, here or in the panel. The request is kept
 * on disk while it waits: an agent's shell ends a command long before a person has read the message, and the next one takes it up again.
 * Null: nobody confirmed it within `patience`, milliseconds.
 */
export async function pairKey(o: Asking & { profile: string; scope: ApiKeyScope; patience: number | null }): Promise<{ scope: string } | null> {
  let request = pendingRequest(o.files, o.baseUrl, o.profile);
  if (!request) {
    const started = await begin(
      o,
      { grant: "key", scope: o.scope },
      `Update the engine, or make a key in the panel and run diversify login --key --profile ${o.profile}.`,
    );
    request = { ...started, scope: o.scope };
    keepRequest(o.files, o.baseUrl, o.profile, request);
  }
  o.show({ userCode: request.userCode, url: linkTo(o, "/settings/integrations#connect", request.userCode), expiresAt: request.expiresAt });
  let answer: Answer | null;
  try {
    answer = await collect(
      o,
      request,
      {
        lost: [
          "The code is no longer valid. If you approved it, the key was made and the answer was lost.",
          "Revoke it in the panel (Settings > Agents & API keys), then run the command again for a new code.",
        ],
        expired: "Run the command again for a new code.",
        cancelled: "Stopped waiting. Run the command again to go on.",
      },
      o.patience,
    );
  } catch (error) {
    if (error instanceof CliError && error.info.code === "login_expired") forgetRequest(o.files, o.baseUrl, o.profile);
    throw error;
  }
  if (answer === null) return null;
  forgetRequest(o.files, o.baseUrl, o.profile);
  if (answer.status !== "approved_key") {
    await endSession(o, answer.token);
    throw notWhatWasAsked();
  }
  // Saved before it is used: the engine gives it once.
  saveCredential(o.files, o.baseUrl, { kind: "key", key: answer.key }, o.profile);
  return { scope: answer.scope };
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
