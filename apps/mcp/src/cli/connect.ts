import { ApiKeyScope, Whoami } from "@diversify/shared";
import { createClient, DiversifyApiError, isInsecureRemote, parseBaseUrl } from "../client.ts";
import { safeText } from "../format.ts";
import { type Credentials, resolveCredentials, savedProfiles } from "./credentials.ts";
import { CliError, EXIT, jsonText, usageError } from "./exit.ts";
import { howToConfirm, loginWithKey, pairKey } from "./login.ts";
import { forgetRequest, pendingRequest } from "./pending.ts";
import type { CliIo } from "./run.ts";
import { parseDuration } from "./watch.ts";

/** `diversify connect`: an API key for this machine that the owner approves in the panel (docs/design/connect.md, agent-access.md). */
export const CONNECT_HELP = `connect: ask the owner for an API key; nobody types or copies it

  Shows a code and where to approve it. The owner compares the code in the panel, chooses the access and its limits, and approves.
  The key is saved here in a file only you can read, and never shown.

  --profile <name>    save it under this name (agent). Then: --profile <name>, or DIVERSIFY_PROFILE
  --access <level>    the access to ask for: read, control, admin or full (full). The owner decides
  --url <url>         the engine's address; the last one used, DIVERSIFY_URL or http://127.0.0.1:8787 when left out
  --timeout <time>    stop waiting after this long, like 50s or 5m. The code stays good for 10 minutes: run the command again to go on
                      waiting. Without a terminal it is 50s
  --cancel            forget the code that is waiting
  --allow-plain-http  send the key unencrypted to an engine on another machine
  --json              one JSON object per line: first the code and the link, then the result

Exit codes: 0 connected, 75 not approved yet (run it again), 4 the code expired.
`;

/** An agent's shell ends a command after a minute or two: this leaves time to say what to do next. */
const WITHOUT_TERMINAL = 50_000;

export interface KeyAsked {
  profile: string;
  /** The access asked for; null: full, or whatever the saved key has. */
  access: ApiKeyScope | null;
  /** Milliseconds; null: as long as the code is good. */
  patience: number | null;
  allowPlain: boolean;
  /** A saved key is good enough while the engine doesn't answer. */
  offline: boolean;
  /** What asks, in the panel's question. */
  client: string;
  json: boolean;
}

/** The access a word names. */
export function accessOf(value: string): ApiKeyScope {
  const scope = ApiKeyScope.safeParse(value);
  if (!scope.success) throw usageError(`--access takes one of: ${ApiKeyScope.options.join(", ")}.`);
  return scope.data;
}

export const patienceHere = (io: CliIo): number | null => (io.canAsk ? null : WITHOUT_TERMINAL);

/** The saved sign-in for the profile. A key in this shell has no say: what is started later works with the saved one. */
const savedFor = (io: CliIo, profile: string): Credentials =>
  resolveCredentials({ ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined, DIVERSIFY_PROFILE: profile }, io.files);

/** A profile that is something else is neither used nor overwritten. */
function refuseOther(io: CliIo, c: Credentials, profile: string): void {
  const other = savedProfiles(io.files).find((p) => p.name === profile);
  if (!other || c.source === "key") return;
  throw new CliError(
    EXIT.access,
    "profile_in_use",
    c.source === "session"
      ? `The profile ${profile} is the owner's sign-in, and an AI client gets only an API key.`
      : `The profile ${profile} is for ${other.engine}.`,
    "Choose another name: --profile <name>.",
  );
}

/** The saved key's access, or null when the engine doesn't take it (any more). */
async function stillGood(io: CliIo, c: Credentials, offline: boolean): Promise<string | null> {
  try {
    return (await createClient(c, io.fetch).get("/api/whoami", Whoami)).scope;
  } catch (error) {
    if (!(error instanceof DiversifyApiError)) throw error;
    if (error.status === 401) return null;
    if (!offline || !error.retryable) throw error;
    io.err(`${c.baseUrl} does not answer now, so the saved key was not checked.\n`);
    return "";
  }
}

const line = (io: CliIo, value: unknown) => io.out(`${jsonText(value)}\n`);

/** Asks the owner by a code. A person at a terminal can type a key instead when the engine can't be asked. */
async function ask(io: CliIo, c: Credentials, o: KeyAsked): Promise<string> {
  const waiting = pendingRequest(io.files, c.baseUrl, o.profile);
  if (waiting && o.access && waiting.scope !== o.access)
    throw usageError(`A code asking for "${waiting.scope}" is still waiting for the owner.`, `diversify connect --profile ${o.profile} --cancel forgets it.`);
  const paired = await pairKey({
    baseUrl: c.baseUrl,
    name: o.client,
    files: io.files,
    profile: o.profile,
    scope: waiting?.scope ?? o.access ?? "full",
    patience: o.patience,
    fetch: io.fetch,
    wait: io.wait,
    show: (login) => {
      const { userCode, url, expiresAt } = login;
      if (o.json) line(io, { status: "pending", profile: o.profile, userCode: safeText(userCode, 20), link: safeText(url, 500), expiresAt });
      io.err(howToConfirm(login, "Approve it in the panel: Settings > Agents & API keys."));
    },
  });
  if (paired) return paired.scope;
  throw new CliError(EXIT.retry, "not_approved_yet", "Not approved yet.", "Run the same command again to go on waiting: the code stays the same.");
}

/** The answers that mean "this engine gives no key by a code". */
const NO_CODES = ["server_too_old", "no_sign_in"];
async function askOrType(io: CliIo, c: Credentials, o: KeyAsked): Promise<string> {
  try {
    return await ask(io, c, o);
  } catch (error) {
    const code = error instanceof CliError || error instanceof DiversifyApiError ? (error instanceof CliError ? error.info.code : error.code) : null;
    if (code === null || code === undefined || !NO_CODES.includes(code)) throw error;
    const byHand = `Make a key in the panel: ${c.baseUrl}/settings/integrations#api-keys`;
    if (!io.canAsk || !io.inIsTerminal)
      throw new CliError(EXIT.access, code, `This engine gives no key by a code. ${byHand}`, `diversify login --key --profile ${o.profile}`);
    io.err(`This engine gives no key by a code. ${byHand}\n`);
    const key = await io.askSecret("API key: ");
    if (!key?.trim()) throw usageError("No key was given. Nothing was changed.");
    return (await loginWithKey({ baseUrl: c.baseUrl, key, files: io.files, profile: o.profile, fetch: io.fetch })).scope;
  }
}

/**
 * Makes sure a key that works is saved under the profile, and asks the owner for one when there is none. Safe to repeat: with a good key
 * it only says so, and a revoked or expired one is replaced.
 */
export async function ensureKey(io: CliIo, o: KeyAsked): Promise<{ baseUrl: string; scope: string; fresh: boolean }> {
  const c = savedFor(io, o.profile);
  refuseOther(io, c, o.profile);
  if (c.source === "key") {
    const scope = await stillGood(io, c, o.offline);
    if (scope !== null) {
      if (o.access && scope && o.access !== scope)
        throw new CliError(
          EXIT.usage,
          "profile_in_use",
          `The profile ${o.profile} already has a key, with the access "${scope}".`,
          `Choose another name, or forget this one first: diversify logout --profile ${o.profile} (the panel revokes it).`,
        );
      return { baseUrl: c.baseUrl, scope, fresh: false };
    }
    io.err(`The key saved as the profile ${o.profile} was revoked or has expired. Asking for a new one.\n`);
  }
  if (isInsecureRemote(c.baseUrl) && !o.allowPlain)
    throw usageError(
      `${c.baseUrl} is plain http on another machine: the key would travel unencrypted.`,
      `Use https or SSH, or accept that: diversify connect --profile ${o.profile} --allow-plain-http.`,
    );
  return { baseUrl: c.baseUrl, scope: await askOrType(io, c, o), fresh: true };
}

interface ConnectOptions {
  access: ApiKeyScope | null;
  timeout: number | null;
  url: string | null;
  on: Set<string>;
}
const SWITCHES = ["--cancel", "--allow-plain-http", "--json", "--help", "-h"];

function optionsOf(words: readonly string[]): ConnectOptions {
  const o: ConnectOptions = { access: null, timeout: null, url: null, on: new Set() };
  for (let i = 0; i < words.length; i++) {
    const [option, inline] = words[i]!.split(/=(.*)/s) as [string, string | undefined];
    const value = () => inline ?? words[++i] ?? "";
    if (option === "--access") o.access = accessOf(value());
    else if (option === "--timeout") o.timeout = parseDuration(value(), "--timeout");
    else if (option === "--url") o.url = parseBaseUrl(value(), "--url");
    else if (SWITCHES.includes(option) && inline === undefined) o.on.add(option);
    else if (option.startsWith("-")) throw usageError(`Unknown option ${option} for connect.`, "diversify connect --help shows them.");
    // Not repeated: most likely a key pasted in the wrong place.
    else throw usageError("connect takes no values: the owner gives the key in the panel.");
  }
  return o;
}

export async function connectCommand(words: readonly string[], shell: CliIo): Promise<number> {
  const { access, timeout, url, on } = optionsOf(words);
  if (on.has("--help") || on.has("-h")) {
    shell.out(CONNECT_HELP);
    return EXIT.ok;
  }
  const io = url === null ? shell : { ...shell, env: { ...shell.env, DIVERSIFY_URL: url } };
  const profile = io.env.DIVERSIFY_PROFILE ?? "agent";
  if (on.has("--cancel")) {
    const there = forgetRequest(io.files, savedFor(io, profile).baseUrl, profile);
    io.err(there ? "Forgotten. The code can still be approved for a few minutes, and then nobody collects the key.\n" : "No code is waiting.\n");
    return EXIT.ok;
  }
  const json = on.has("--json");
  const { baseUrl, scope, fresh } = await ensureKey(io, {
    profile,
    access,
    patience: timeout ?? patienceHere(io),
    allowPlain: on.has("--allow-plain-http"),
    offline: false,
    client: clientHere(io, profile),
    json,
  });
  if (json) line(io, { status: "connected", profile, engine: baseUrl, scope, fresh });
  io.err(`${fresh ? "Connected" : "Already connected"} to ${baseUrl} (profile ${profile}) with an API key (${scope}).\n`);
  if (fresh) io.err(`Use it with --profile ${profile}, or DIVERSIFY_PROFILE=${profile}.\n`);
  return EXIT.ok;
}

/** "me@laptop" and "cursor" make "cursor@laptop": what the owner reads in the panel. */
export const clientHere = (io: CliIo, client: string): string => `${client}@${io.deviceName.split("@").at(-1)}`;
