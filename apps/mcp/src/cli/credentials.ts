import { EnvConflictError, resolveEnv } from "@diversify/shared";
import { z } from "zod";
import { cliUserAgent, ConfigError, DEFAULT_URL, isInsecureRemote, loadConfig, parseBaseUrl, type ClientConfig } from "../client.ts";

/** The CLI's own files (credentials, history): a folder only this user reads. Injected, so tests touch no home folder. */
export interface ConfigFiles {
  read(name: string): string | null;
  /** Replaces the file whole, readable by its owner only. */
  write(name: string, text: string): void;
}

const Saved = z.object({
  version: z.literal(1),
  /** The engine used when DIVERSIFY_URL is not set: the last one signed in to. */
  current: z.string().nullable(),
  engines: z.record(
    z.string(),
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("session"), token: z.string(), address: z.string(), expiresAt: z.string() }),
      z.object({ kind: z.literal("key"), key: z.string() }),
    ]),
  ),
});
type Saved = z.infer<typeof Saved>;
export type SavedCredential = Saved["engines"][string];

const FILE = "credentials.json";
const nothing = (): Saved => ({ version: 1, current: null, engines: {} });

/** `forgiving`: a damaged file reads as empty, for signing in again and out. */
function load(files: ConfigFiles, forgiving = false): Saved {
  const text = files.read(FILE);
  if (text === null) return nothing();
  try {
    return Saved.parse(JSON.parse(text));
  } catch {
    if (forgiving) return nothing();
    // Its content is never quoted: it holds a key or a session.
    throw new ConfigError("The saved sign-in can't be read. Run diversify login again.");
  }
}

export interface Credentials extends ClientConfig {
  /** Where it comes from, for `status` and for what a refusal advises. */
  source: "env" | "session" | "key" | "none";
  address: string | null;
  warnings: string[];
}

/**
 * Which engine, and as whom. DIVERSIFY_API_KEY wins over a saved sign-in, and then the address is the environment's too: a narrow key
 * given to a script never turns into the owner's session, and is never sent to the engine somebody last signed in to.
 */
export function resolveCredentials(env: Record<string, string | undefined>, files: ConfigFiles, forgiving = false): Credentials {
  let values: Record<string, string | undefined>;
  try {
    values = resolveEnv(["DIVERSIFY_URL", "DIVERSIFY_API_KEY"], env).values;
  } catch (error) {
    if (error instanceof EnvConflictError) throw new ConfigError(error.message);
    throw error;
  }
  const userAgent = cliUserAgent();
  const insecure = (baseUrl: string, what: string) =>
    isInsecureRemote(baseUrl) ? [`${baseUrl} is plain http on a non-local host, so ${what} travels unencrypted. Use https.`] : [];
  // A key that came out empty ($(cat missing-file)) must not turn a script into the owner.
  if (["DIVERSIFY_API_KEY", "ACCRUE_API_KEY"].some((name) => env[name] !== undefined) && !values.DIVERSIFY_API_KEY?.trim())
    throw new ConfigError("DIVERSIFY_API_KEY is set but empty. Give it a key, or unset it to use the saved sign-in.", "key");
  if (values.DIVERSIFY_API_KEY?.trim()) {
    const { deprecatedEnv, ...config } = loadConfig(env, "Set it in this shell's environment.");
    return { ...config, userAgent, source: "env", address: null, warnings: [...deprecatedEnv, ...insecure(config.baseUrl, "the API key")] };
  }
  const saved = load(files, forgiving);
  const baseUrl = parseBaseUrl(values.DIVERSIFY_URL?.trim() || saved.current || DEFAULT_URL);
  const mine = Object.hasOwn(saved.engines, baseUrl) ? saved.engines[baseUrl] : undefined;
  if (mine?.kind === "session")
    return { baseUrl, userAgent, session: mine.token, source: "session", address: mine.address, warnings: insecure(baseUrl, "your sign-in") };
  if (mine?.kind === "key") return { baseUrl, userAgent, apiKey: mine.key, source: "key", address: null, warnings: insecure(baseUrl, "the API key") };
  return { baseUrl, userAgent, source: "none", address: null, warnings: [] };
}

/** The session saved for an engine, if there is one. */
export function savedSession(files: ConfigFiles, baseUrl: string): string | null {
  try {
    const mine = load(files).engines[baseUrl];
    return mine?.kind === "session" ? mine.token : null;
  } catch {
    return null;
  }
}

/** Fails before a sign-in is asked for, not after the engine has opened a session nobody could keep. */
export function checkWritable(files: ConfigFiles): void {
  const now = files.read(FILE) ?? `${JSON.stringify(nothing())}\n`;
  try {
    files.write(FILE, now);
  } catch (error) {
    throw new ConfigError(
      `The sign-in can't be saved: ${error instanceof Error && "code" in error ? String(error.code) : "the folder is not writable"}. Set DIVERSIFY_CONFIG_DIR to a folder that is.`,
    );
  }
}

export function saveCredential(files: ConfigFiles, baseUrl: string, credential: SavedCredential): void {
  const saved = load(files, true);
  files.write(FILE, `${JSON.stringify({ ...saved, current: baseUrl, engines: { ...saved.engines, [baseUrl]: credential } }, null, 2)}\n`);
}

export function forgetCredential(files: ConfigFiles, baseUrl: string): void {
  const saved = load(files, true);
  const { [baseUrl]: _gone, ...engines } = saved.engines;
  files.write(FILE, `${JSON.stringify({ ...saved, engines }, null, 2)}\n`);
}
