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
  [key: string]: unknown;
}

/** By the kind of failure and whether repeating helps, never by the text. */
export function exitCodeOf(error: Pick<ErrorInfo, "kind" | "retryable">): number {
  if (error.kind === "auth" || error.kind === "forbidden") return EXIT.access;
  if (error.kind === "invalid_arguments" || error.kind === "invalid_input" || error.kind === "invalid") return EXIT.usage;
  // A write that may have gone through is not retryable, so it never answers 75: a script must not send it twice.
  if (error.retryable) return EXIT.retry;
  return EXIT.failed;
}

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
