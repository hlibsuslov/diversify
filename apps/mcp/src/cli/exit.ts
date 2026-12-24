/** What the shell sees. A contract for scripts: change it only with a note in UPGRADING.md (docs/design/cli.md, "Exit codes"). */
export const EXIT = {
  ok: 0,
  /** Refused or failed. */
  failed: 1,
  /** The call itself is wrong: command, option or value. */
  usage: 2,
  /** The owner's consent is missing. */
  consent: 3,
  /** The key is missing, rejected or too narrow. */
  access: 4,
  /** --wait: the change was accepted and goes on, or its end could not be seen. Repeating it would do it twice. */
  going: 5,
  /** Temporary (sysexits EX_TEMPFAIL): the same call may work later. */
  retry: 75,
  interrupted: 130,
} as const;

/** The `error` object of a tool result (toolkit.ts errorResult): the same one MCP clients read. */
export interface ErrorInfo {
  code: string;
  kind: string;
  retryable: boolean;
  message: string;
  nextAction: string | null;
  /** False: the request surely never left. */
  sent?: boolean;
  [key: string]: unknown;
}

/** The answer was lost, so the change may have been made. */
export const outcomeUnknown = (error: Pick<ErrorInfo, "kind" | "sent">): boolean =>
  error.sent !== false && ["timeout", "network", "server"].includes(error.kind);

/**
 * By the kind of failure and whether repeating helps, never by the text. `repeatable`: sending the command twice does no harm (a read,
 * a stop). Another change is not repeated blindly when its answer was lost: the owner may have changed the same thing in between.
 */
export function exitCodeOf(error: Pick<ErrorInfo, "kind" | "retryable" | "sent">, repeatable = true): number {
  if (error.kind === "auth" || error.kind === "forbidden") return EXIT.access;
  if (error.kind === "invalid_arguments" || error.kind === "invalid_input" || error.kind === "invalid") return EXIT.usage;
  if (!repeatable && outcomeUnknown(error)) return EXIT.failed;
  if (error.retryable) return EXIT.retry;
  return EXIT.failed;
}

/** JSON for a terminal: still the same JSON, with nothing in it that could move the cursor or turn the text around. */
export const jsonText = (value: unknown, indent?: number): string =>
  JSON.stringify(value, null, indent).replace(
    /[\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/** Stops the command with its exit code and the same error object MCP gives. */
export class CliError extends Error {
  readonly exit: number;
  readonly info: ErrorInfo;
  constructor(exit: number, code: string, message: string, nextAction: string | null = null) {
    super(message);
    this.name = "CliError";
    this.exit = exit;
    this.info = { code, kind: code, retryable: exit === EXIT.retry, message, nextAction };
  }
}

export const usageError = (message: string, nextAction: string | null = null): CliError => new CliError(EXIT.usage, "invalid_arguments", message, nextAction);
