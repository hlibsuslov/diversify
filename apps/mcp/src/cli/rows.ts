import { CliError, EXIT, usageError } from "./exit.ts";
import { commandOf } from "./names.ts";

/**
 * Lists as a table for a spreadsheet (`--csv`) and as bare ids for the next command (`--ids`). Which field of an answer is the list, and which
 * field of a row is what other commands take: a test keeps every list-... command in here.
 */
const ROWS: Record<string, { at: string; id: string | null }> = {
  list_chains: { at: "chains", id: "key" },
  list_wallets: { at: "wallets", id: "id" },
  get_wallet_balances: { at: "balances", id: "asset" },
  list_token_accounts: { at: "accounts", id: "address" },
  list_address_book: { at: "entries", id: "id" },
  list_baskets: { at: "baskets", id: "id" },
  list_basket_changes: { at: "changes", id: "id" },
  list_strategies: { at: "strategies", id: "id" },
  list_strategy_lanes: { at: "lanes", id: "walletId" },
  list_lane_transfers: { at: "transfers", id: "id" },
  list_transfer_requests: { at: "requests", id: "id" },
  list_wallet_residuals: { at: "residuals.assets", id: "asset" },
  list_executions: { at: "executions", id: "id" },
  list_deposits: { at: "deposits", id: "id" },
  list_events: { at: "events", id: "id" },
  // The same address may be on two chains, so an address alone names no token.
  list_unavailable_tokens: { at: "tokens", id: null },
  search_tokens: { at: "items", id: null },
  get_watchlist: { at: "tokens", id: null },
  browse_assets: { at: "catalog.rows", id: "id" },
  list_passkeys: { at: "items", id: "id" },
  list_api_keys: { at: "items", id: "id" },
  list_sign_in_wallets: { at: "items", id: "address" },
  list_sessions: { at: "items", id: "id" },
  list_providers: { at: "items", id: "id" },
};
export const isList = (toolName: string): boolean => Object.hasOwn(ROWS, toolName);

export type RowForm = "csv" | "ids";

/** Refused before the call, not after it: the command may take long. */
export function checkRows(toolName: string, form: RowForm): void {
  const list = isList(toolName) ? ROWS[toolName]! : null;
  if (!list) throw usageError(`--${form} is for lists; ${commandOf(toolName)} answers with something else.`, "--json and --pick work for every command.");
  if (form === "ids" && list.id === null)
    throw usageError(`${commandOf(toolName)} has no ids: a token is a chain and an address.`, "Use --csv, or --pick with the fields you need.");
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function rowsOf(toolName: string, data: unknown): Record<string, unknown>[] {
  const found = ROWS[toolName]!.at.split(".").reduce<unknown>((v, k) => (isObject(v) ? v[k] : undefined), data);
  if (!Array.isArray(found)) throw new CliError(EXIT.failed, "no_rows", "There is no list in the answer. With --pick, name fields of the list.");
  return found.filter(isObject);
}

/** How many there are beyond those in the answer; 0 when the answer does not say. */
export function leftOut(toolName: string, data: Record<string, unknown>): number {
  const total = isObject(data.catalog) ? data.catalog.total : data.total;
  return typeof total === "number" ? Math.max(0, total - rowsOf(toolName, data).length) : 0;
}

export function idsText(toolName: string, data: unknown): string {
  const { id } = ROWS[toolName]!;
  return rowsOf(toolName, data)
    .map((r) => `${String(r[id!])}\n`)
    .join("");
}

const NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
/** What a spreadsheet would run instead of show; the full-width forms count too (OWASP, "CSV Injection", read 2026-12). */
const FORMULA = /^\s*[=+\-@＝＋－＠]/;

/** One value in one cell. Names of tokens and strategies are other people's text: none of it may become a formula or a new line. */
export function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = (typeof value === "string" ? value : JSON.stringify(value)).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ");
  const safe = FORMULA.test(text) && !NUMBER.test(text) ? `'${text}` : text;
  return /[",;]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** `state.potUsd` for a field inside a field; a list stays one cell of JSON. */
function flat(row: Record<string, unknown>, at = ""): [string, unknown][] {
  return Object.entries(row).flatMap(([k, v]): [string, unknown][] => (isObject(v) ? flat(v, `${at}${k}.`) : [[at + k, v]]));
}

/** RFC 4180 with a header row; nothing at all for an empty list, which has no columns to name. */
export function csvText(toolName: string, data: unknown): string {
  const rows = rowsOf(toolName, data).map((r) => new Map(flat(r)));
  const all = [...new Set(rows.flatMap((r) => [...r.keys()]))];
  // An object that is null in some rows has its fields as columns already.
  const columns = all.filter((c) => !(all.some((o) => o.startsWith(`${c}.`)) && rows.every((r) => (r.get(c) ?? null) === null)));
  if (rows.length === 0) return "";
  return [columns.map(cell), ...rows.map((r) => columns.map((c) => cell(r.get(c))))].map((r) => `${r.join(",")}\r\n`).join("");
}
