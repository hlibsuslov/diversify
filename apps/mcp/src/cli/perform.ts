import { randomUUID } from "node:crypto";
import { redactRpcUrl, Whoami } from "@diversify/shared";
import type { z } from "zod";
import { createClient, type DiversifyClient } from "../client.ts";
import { allowedFor, createToolContext } from "../tools.ts";
import type { Tool } from "../toolkit.ts";
import { covered, fieldsOf } from "./args.ts";
import { consentFor, phraseFor, type Consent } from "./consent.ts";
import type { Credentials } from "./credentials.ts";
import { CliError, EXIT, exitCodeOf, outcomeUnknown, type ErrorInfo } from "./exit.ts";
import { commandOf } from "./names.ts";
import type { Command } from "./owner-commands.ts";
import { previewClient, type CaughtWrite } from "./preview.ts";

export type Who = z.output<typeof Whoami>;
export type ToolResult = Awaited<ReturnType<Tool["call"]>>;

/** What a person is asked before a change goes out. */
export interface Question {
  command: Command;
  level: Exclude<Consent, "none">;
  /** The request as it would go out; null when the tool itself would send none. */
  write: CaughtWrite | null;
  /** The words to type instead of a yes. */
  phrase: string | null;
  who: Who | null;
}

/** The person at the terminal, asked by lines (run.ts) or by dialogs (the interactive mode). */
export interface Person {
  agrees(question: Question): Promise<boolean>;
  /** Null: the person gave up. */
  secret(label: string): Promise<string | null>;
}

/** Tools for full keys only: the server refuses them to the owner, who has `withdraw`. */
const KEYS_ONLY = new Set(["preview_send", "send_assets"]);

export const isOwner = (who: Who | null): boolean => who?.kind === "owner";

/** Whether this sign-in may use a command; unknown rights hide nothing. */
export function mayUse(who: Who | null, command: Command): boolean {
  if (who === null) return true;
  if (isOwner(who)) return !KEYS_ONLY.has(command.name);
  return !command.owner?.ownerOnly && allowedFor(who.scope, command);
}

/** Who the engine says this is, or null when it can't be asked now. */
export async function askWho(api: DiversifyClient): Promise<Who | null> {
  try {
    return await api.get("/api/whoami", Whoami, { timeoutMs: 3_000 });
  } catch {
    return null;
  }
}

export function refuseAccess(command: Command, who: Who | null, credentials: Credentials): void {
  const name = commandOf(command.name);
  if (credentials.source === "none" && who === null) return;
  if (command.owner?.ownerOnly && credentials.apiKey)
    throw new CliError(
      EXIT.access,
      "owner_required",
      `${name} is the owner's: no API key may do it.`,
      credentials.source === "env" ? "Unset DIVERSIFY_API_KEY and run diversify login." : "Run diversify login and choose the panel.",
    );
  if (command.scope === "read" || mayUse(who, command)) return;
  if (isOwner(who)) throw new CliError(EXIT.access, "forbidden", `${name} is for API keys; the owner has withdraw.`, "diversify help withdraw");
  throw new CliError(
    EXIT.access,
    "forbidden",
    `${name} needs a key with the "${command.scope}" scope; this key has "${who!.scope}".`,
    "Run diversify login to sign in as the owner, or ask the owner for such a key.",
  );
}

/** Runs the command up to its write and returns that write, or null when it would send none. */
export async function previewOf(command: Command, args: Record<string, unknown>, api: DiversifyClient): Promise<CaughtWrite | null> {
  // The words of a phrase are asked for after this.
  const phrase = phraseFor(command, args);
  if (phrase) args = { ...args, [phrase.field]: phrase.words };
  if (command.owner) {
    const { method, path, query, body } = await command.owner.preview(args, createToolContext(api));
    if (method === "GET") return null;
    return { method, path: query && Object.keys(query).length > 0 ? `${path}?${new URLSearchParams(query)}` : path, body: covered(body), changes: null };
  }
  const preview = previewClient(api);
  const result = await command.call(args, createToolContext(preview.api));
  const write = preview.caught();
  if (!write && result.isError) throw failure(result);
  return write;
}

/** `repeatable`: see exitCodeOf. */
export function failure(result: ToolResult, repeatable = true, idempotencyKey?: unknown): CliError {
  const info = (result.structuredContent as { error: ErrorInfo }).error;
  if (!repeatable && outcomeUnknown(info)) {
    const nextAction =
      typeof idempotencyKey === "string"
        ? `It may have gone through. Repeating it with --idempotency-key ${idempotencyKey} does not do it twice.`
        : "It may have gone through. Read the state before repeating it.";
    const error = new CliError(EXIT.failed, info.code, info.message);
    Object.assign(error.info, info, { retryable: false, nextAction });
    return error;
  }
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  const error = new CliError(exitCodeOf(info, repeatable), info.code, text);
  Object.assign(error.info, info);
  return error;
}

const LABELS: Record<string, string> = { password: "Master password", current: "Current master password", next: "New master password" };
export function secretLabel(command: Command, field: string): string {
  return LABELS[field] ?? fieldsOf(command.inputSchema).find((f) => f.name === field)?.description ?? field;
}

/** Addresses of RPC nodes often hold a provider's key: a terminal's log and an agent's context see only where they point. */
function redacted(result: ToolResult): ToolResult {
  const url = (s: string) => s.replace(/\b(?:https?|wss?):\/\/[^\s"',)]+/g, redactRpcUrl);
  const deep = (v: unknown): unknown =>
    typeof v === "string"
      ? url(v)
      : Array.isArray(v)
        ? v.map(deep)
        : typeof v === "object" && v !== null
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]))
          : v;
  return {
    ...result,
    content: result.content.map((part) => (part.type === "text" ? { ...part, text: url(part.text) } : part)),
    structuredContent: deep(result.structuredContent) as Record<string, unknown>,
  };
}

export interface Performed {
  result: ToolResult;
  /** The arguments without the secrets, for the screen and the history. */
  shown: Record<string, unknown>;
}

/**
 * One command from its checked arguments to its answer: rights, consent, secrets, the call. The same path for a command line and for
 * the interactive mode; they differ only in how `person` is asked. `person` null: nobody can be asked.
 */
export async function perform(
  command: Command,
  given: Record<string, unknown>,
  o: { credentials: Credentials; fetch?: typeof fetch | undefined; agreed: boolean; person: Person | null; who?: Who | null | undefined; signal?: AbortSignal },
): Promise<Performed> {
  const name = commandOf(command.name);
  const secrets = command.owner?.secrets ?? [];
  const shown = Object.fromEntries(Object.entries(given).filter(([k]) => !secrets.includes(k)));
  const args = { ...given };
  // Chosen here, so that a lost answer can be asked for again: the engine does the same key once.
  if ("idempotencyKey" in command.inputSchema && args.idempotencyKey === undefined) args.idempotencyKey = randomUUID();
  const level = consentFor(command, args);
  const phrase = phraseFor(command, args);
  const spoken = phrase !== null && args[phrase.field] === phrase.words;
  // A phrase is typed, never waved through with --yes.
  const agreed = level === "none" || spoken || (o.agreed && phrase === null);
  if (!agreed && !o.person) {
    throw new CliError(
      EXIT.consent,
      "owner_consent_required",
      phrase
        ? `${name} takes the words "${phrase.words}".`
        : level === "spend"
          ? `${name} moves money, or lets it move, so it needs the owner's consent.`
          : `${name} changes how the engine works, so it needs the owner's consent.`,
      phrase ? null : "Show the change with --dry-run; once the owner agrees, repeat with --yes.",
    );
  }
  const missing = () => (command.owner?.needs(args) ?? []).filter((s) => args[s] === undefined);
  if (!o.person && missing().length > 0) {
    const option = `--${missing()[0]}`;
    throw new CliError(
      EXIT.usage,
      "secret_required",
      `${name} needs a secret: ${secretLabel(command, missing()[0]!)}`,
      `Pass it on stdin (${option} -) or from a file (${option} @file).`,
    );
  }

  const api = createClient(o.credentials, o.fetch);
  const needsRights = command.scope !== "read" || command.owner?.ownerOnly;
  const who = o.who !== undefined ? o.who : needsRights || level === "spend" ? await askWho(api) : null;
  // Stopped while asking: nothing is asked or sent after that.
  o.signal?.throwIfAborted();
  refuseAccess(command, who, o.credentials);

  if (!agreed) {
    const write = await previewOf(command, args, api);
    if (!(await o.person!.agrees({ command, level: level as Question["level"], write, phrase: phrase?.words ?? null, who })))
      throw new CliError(EXIT.consent, "owner_consent_required", "Nothing was changed.");
    if (phrase) args[phrase.field] = phrase.words;
  }
  const ask = async (field: string) => {
    const value = await o.person!.secret(secretLabel(command, field));
    if (value === null || value === "") throw new CliError(EXIT.consent, "owner_consent_required", "Nothing was changed.");
    // A slip in a password nobody can see would lock its owner out: a new one is typed twice.
    if (command.owner?.twice.includes(field) && (await o.person!.secret(`${secretLabel(command, field)}, once more`)) !== value)
      throw new CliError(EXIT.usage, "passwords_differ", "The two are not the same. Nothing was changed.");
    args[field] = value;
  };
  for (const field of missing()) await ask(field);

  o.signal?.throwIfAborted();
  const ctx = createToolContext(api);
  let result = await command.call(args, ctx);
  // Some changes need the master password only sometimes (raising a limit, ending a newer sign-in): the server says when.
  const code = (r: ToolResult) => (r.isError ? (r.structuredContent as { error: ErrorInfo }).error.code : null);
  if (code(result) === "password_required" && secrets.includes("password") && args.password === undefined && o.person) {
    await ask("password");
    result = await command.call(args, ctx);
  }
  if (result.isError) throw failure(result, level === "none" && !command.owner?.adds, args.idempotencyKey);
  return { result: ["get_settings", "update_sources"].includes(command.name) ? redacted(result) : result, shown };
}
