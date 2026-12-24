import { EnvConflictError, resolveEnv } from "@diversify/shared";
import { z } from "zod";
import { cliUserAgent, ConfigError, DEFAULT_URL, isInsecureRemote, loadConfig, parseBaseUrl, type ClientConfig } from "../client.ts";

/** The CLI's own files (credentials, history): a folder only this user reads. Injected, so tests touch no home folder. */
export interface ConfigFiles {
  read(name: string): string | null;
  /** Replaces the file whole, readable by its owner only. */
  write(name: string, text: string): void;
}

const Credential = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), token: z.string(), address: z.string(), expiresAt: z.string() }),
  z.object({ kind: z.literal("key"), key: z.string() }),
]);
export type SavedCredential = z.infer<typeof Credential>;

const Saved = z.object({
  version: z.literal(1),
  /** The engine used when DIVERSIFY_URL is not set: the last one signed in to. */
  current: z.string().nullable(),
  engines: z.record(z.string(), Credential),
  /** Sign-ins by name, beside the one each engine has: several keys for one engine, one per agent. Files from before profiles have none. */
  profiles: z.record(z.string(), z.object({ url: z.string(), credential: Credential })).optional(),
});
type Saved = z.infer<typeof Saved>;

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
  /** The name it is saved under (--profile), when one was asked for. With source "none": nothing is saved under it for this engine. */
  profile: string | null;
  warnings: string[];
}

/** The profile asked for, or null. An empty name is refused as an empty key is: a script must not become somebody else for want of it. */
function profileIn(env: Record<string, string | undefined>): string | null {
  const name = env.DIVERSIFY_PROFILE;
  if (name === undefined) return null;
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(name))
    throw new ConfigError("A profile's name (--profile, DIVERSIFY_PROFILE) is 1 to 40 letters, digits, dots, dashes or underscores.");
  return name;
}

const own = <T>(all: Record<string, T> | undefined, key: string): T | undefined => (all && Object.hasOwn(all, key) ? all[key] : undefined);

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
  const profile = profileIn(env);
  const userAgent = cliUserAgent();
  const insecure = (baseUrl: string, what: string) =>
    isInsecureRemote(baseUrl) ? [`${baseUrl} is plain http on a non-local host, so ${what} travels unencrypted. Use https.`] : [];
  // A key that came out empty ($(cat missing-file)) must not turn a script into the owner.
  if (["DIVERSIFY_API_KEY", "ACCRUE_API_KEY"].some((name) => env[name] !== undefined) && !values.DIVERSIFY_API_KEY?.trim())
    throw new ConfigError("DIVERSIFY_API_KEY is set but empty. Give it a key, or unset it to use the saved sign-in.", "key");
  if (values.DIVERSIFY_API_KEY?.trim()) {
    // Two answers to "as whom": neither is guessed.
    if (profile !== null) throw new ConfigError("DIVERSIFY_API_KEY and a profile are both set. Unset one of them.");
    const { deprecatedEnv, ...config } = loadConfig(env, "Set it in this shell's environment.");
    return { ...config, userAgent, source: "env", address: null, profile, warnings: [...deprecatedEnv, ...insecure(config.baseUrl, "the API key")] };
  }
  const saved = load(files, forgiving);
  const asked = values.DIVERSIFY_URL?.trim();
  const named = profile === null ? undefined : own(saved.profiles, profile);
  const baseUrl = parseBaseUrl(asked || named?.url || saved.current || DEFAULT_URL);
  // A profile's key goes only to the engine it was made for, and what is not saved under the name is never replaced by another sign-in.
  const mine = profile === null ? own(saved.engines, baseUrl) : named?.url === baseUrl ? named.credential : undefined;
  const as = { baseUrl, userAgent, address: null, profile };
  if (mine?.kind === "session") return { ...as, session: mine.token, source: "session", address: mine.address, warnings: insecure(baseUrl, "your sign-in") };
  if (mine?.kind === "key") return { ...as, apiKey: mine.key, source: "key", warnings: insecure(baseUrl, "the API key") };
  return { ...as, source: "none", warnings: [] };
}

const SAVE_ONE = (profile: string) => `diversify login --key --profile ${profile}`;

/**
 * The key an MCP server over stdio works with: DIVERSIFY_API_KEY, or the one saved under the profile asked for. Never the owner's sign-in,
 * and without a profile never whatever was saved last: a client must not become whoever signed in at this terminal.
 */
export function mcpKey(
  env: Record<string, string | undefined>,
  files: ConfigFiles,
): ClientConfig & { apiKey: string; deprecatedEnv: string[]; profile: string | null } {
  const keyed = env.DIVERSIFY_API_KEY !== undefined || env.ACCRUE_API_KEY !== undefined;
  if (keyed || env.DIVERSIFY_PROFILE === undefined) {
    if (keyed && env.DIVERSIFY_PROFILE !== undefined) throw new ConfigError("DIVERSIFY_API_KEY and a profile are both set. Unset one of them.");
    const hint = `Pass it in the MCP server's environment, or save it once (${SAVE_ONE("<name>")}) and start with diversify mcp serve --profile <name>.`;
    return { ...loadConfig(env, hint), profile: null };
  }
  const { baseUrl, apiKey, source, profile } = resolveCredentials(env, files);
  if (source === "session")
    throw new ConfigError(`The profile ${profile} is the owner's sign-in. The MCP server takes only an API key: ${SAVE_ONE("<another name>")}`, "key");
  if (apiKey === undefined || profile === null)
    throw new ConfigError(`No API key is saved as the profile ${profile} for ${baseUrl}: ${SAVE_ONE(profile ?? "<name>")}`, "key");
  return { baseUrl, apiKey, deprecatedEnv: [], profile };
}

/** The profiles there are: where each goes and what kind of sign-in it is. Never the key. */
export const savedProfiles = (files: ConfigFiles): { name: string; engine: string; signedInBy: SavedCredential["kind"] }[] =>
  Object.entries(load(files).profiles ?? {}).map(([name, p]) => ({ name, engine: p.url, signedInBy: p.credential.kind }));

/** The session saved for an engine, or under a name, if there is one. */
export function savedSession(files: ConfigFiles, baseUrl: string, profile: string | null = null): string | null {
  try {
    const saved = load(files);
    const named = profile === null ? undefined : own(saved.profiles, profile);
    const mine = profile === null ? own(saved.engines, baseUrl) : named?.url === baseUrl ? named.credential : undefined;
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

const save = (files: ConfigFiles, saved: Saved): void => files.write(FILE, `${JSON.stringify(saved, null, 2)}\n`);

/** Under a name it stands beside the others: which engine is used without one stays as it was. */
export function saveCredential(files: ConfigFiles, baseUrl: string, credential: SavedCredential, profile: string | null = null): void {
  const saved = load(files, true);
  if (profile !== null) save(files, { ...saved, profiles: { ...saved.profiles, [profile]: { url: baseUrl, credential } } });
  else save(files, { ...saved, current: baseUrl, engines: { ...saved.engines, [baseUrl]: credential } });
}

export function forgetCredential(files: ConfigFiles, baseUrl: string, profile: string | null = null): void {
  const saved = load(files, true);
  if (profile !== null) {
    const { [profile]: _gone, ...profiles } = saved.profiles ?? {};
    save(files, { ...saved, profiles });
    return;
  }
  const { [baseUrl]: _gone, ...engines } = saved.engines;
  save(files, { ...saved, engines });
}
