import { z } from "zod";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";
import {
  BaseUnits,
  NATIVE,
  Token,
  UNKNOWN_ERROR_CODE,
  MAX_BASKET_ITEMS,
  Wallet,
  errorCodeInfo,
  errorCodeOf,
  normalizeAsset,
  parseUnits,
  redactSecrets,
  type ChainKey,
} from "@diversify/shared";
import { DiversifyApiError, type DiversifyClient } from "./client.ts";
import { nativeInfo, untrusted, UNTRUSTED_NOTE, UNTRUSTED_OPEN, type AssetInfo, type AssetLookup } from "./format.ts";

// ---------- tool plumbing ----------

export type Shape = Record<string, z.ZodType>;

export interface ToolOutput {
  /** Concise human-readable summary. */
  text: string;
  /** Full data, returned as structuredContent (always an object). */
  data: Record<string, unknown>;
}

/** API key scopes, least first: each includes the one before it (apps/server/src/api/http.ts apiKeyAllowed). */
export const SCOPES = ["read", "control", "admin", "full"] as const;
export type Scope = (typeof SCOPES)[number];

export interface ToolContext {
  api: DiversifyClient;
  resolveAssets: AssetResolver;
  /** Told the key's scope whenever a tool reads it (get_permissions), so the server can show the tools that scope may use. */
  onScope?: (scope: Scope) => void;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  /** The shape of structuredContent on success; the SDK checks every result against it. */
  outputSchema?: Shape;
  annotations: ToolAnnotations;
  /** The least API key scope the server accepts for this tool. */
  scope: Scope;
  /** Validates the arguments (an unknown one is refused, never dropped), runs the tool and maps every failure to an `isError` result. */
  call(rawArgs: unknown, ctx: ToolContext): Promise<CallToolResult>;
}

export interface ToolDef<S extends Shape> {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  outputSchema?: Shape;
  annotations: ToolAnnotations;
  /** Default: "read" for a read-only tool, else "admin". */
  scope?: Scope;
  /** For a person or a program, never a model: no note about others' text is added to the answer. */
  forPeople?: boolean;
  run(args: z.output<z.ZodObject<S>>, ctx: ToolContext): Promise<ToolOutput>;
}

/** A problem with the caller's input that the model can fix. */
export class ToolError extends Error {
  readonly nextAction: string | null;
  constructor(message: string, nextAction: string | null = null) {
    super(message);
    this.name = "ToolError";
    this.nextAction = nextAction;
  }
}

/**
 * A failure the agent can act on without parsing prose: structuredContent.error carries a stable code, the HTTP status, whether
 * repeating the same call later can help, and the next action; the text says the same for a person.
 */
/**
 * What kind of problem an error is, for an agent deciding what to do: validation (fix the call), permission (ask the owner),
 * not_found, state (the engine refuses now: vault locked, emergency stop, strategy closed, plan changed), rate_limit and
 * infrastructure (retry later), internal (report it).
 */
export function errorCategory(kind: string, status: number | null): string {
  if (kind === "invalid_arguments" || kind === "invalid_input" || kind === "invalid") return "validation";
  if (kind === "auth" || kind === "forbidden") return "permission";
  if (kind === "not_found") return "not_found";
  if (kind === "rate_limited") return "rate_limit";
  if (kind === "server" || kind === "network" || kind === "timeout" || kind === "protocol" || (status !== null && status >= 502)) return "infrastructure";
  if (kind === "rejected" || status === 409 || status === 423) return "state";
  return "internal";
}

export function errorResult(
  raw: string,
  error: {
    code: string;
    kind?: string;
    status?: number | null;
    retryable?: boolean;
    nextAction?: string | null;
    nextRetryAt?: string | null;
    dvfCode?: string | null;
    sent?: boolean;
  } = {
    code: "error",
  },
): CallToolResult {
  // The API's text can quote a provider's URL or header with its key: redacted before an agent sees it.
  const message = redactSecrets(raw);
  const dvf = error.dvfCode ? errorCodeInfo(error.dvfCode) : null;
  // The plain title leads; the code follows it, for the owner to look up.
  const lead = dvf ? `${dvf.title}: ` : "";
  const meaning = dvf ? `\nWhat to do: ${dvf.action} (${dvf.code})` : "";
  const next = error.nextAction ? `\nNext: ${error.nextAction}` : "";
  return {
    isError: true,
    content: [{ type: "text", text: withUntrustedNote(`${lead}${message}${meaning}${next}`) }],
    structuredContent: {
      error: {
        code: error.code,
        dvfCode: dvf?.code ?? null,
        kind: error.kind ?? error.code,
        category: errorCategory(error.kind ?? error.code, error.status ?? null),
        status: error.status ?? null,
        message,
        retryable: error.retryable ?? false,
        nextAction: error.nextAction ?? null,
        nextRetryAt: error.nextRetryAt ?? null,
        // Said only when it is certain: the request never left, so nothing changed.
        ...(error.sent === false ? { sent: false } : {}),
      },
    },
  };
}

/**
 * The public DVF code of a refusal the engine explained (a state or a check: vault locked, cross-chain off, fee limit), or null.
 * Failures of the hop between this server and the API (auth, not found, network, the API's own 5xx) have no DVF code: those
 * codes name the chain's RPC and outside providers, and reading "502" as an RPC outage would mislead.
 */
export function dvfCodeOf(error: DiversifyApiError): string | null {
  if (error.kind !== "rejected" && error.kind !== "invalid") return null;
  const code = errorCodeOf(error.message, error.code);
  return code && code !== UNKNOWN_ERROR_CODE ? code : null;
}

export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
}

/** Fields a schema silently left out, at any depth ("gasTopUp.enbled"): a slip there would read as done. */
export function droppedFields(given: unknown, parsed: unknown, at = ""): string[] {
  if (Array.isArray(given) && Array.isArray(parsed)) return given.flatMap((v, i) => droppedFields(v, parsed[i], `${at}${at && "."}${i}`));
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isObject(given) || !isObject(parsed)) return [];
  return Object.keys(given).flatMap((k) => {
    const path = `${at}${at && "."}${k}`;
    if (given[k] === undefined) return [];
    return Object.hasOwn(parsed, k) ? droppedFields(given[k], parsed[k], path) : [path];
  });
}

type JsonNode = { [k: string]: unknown; properties?: Record<string, JsonNode>; items?: JsonNode; anyOf?: JsonNode[]; oneOf?: JsonNode[] };

/** An input's JSON schema with no unknown field at any depth: what the tool accepts. Free-key records keep their keys. */
export function strictJson(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictJson);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, strictJson(v)]));
  if (out.type === "object" && typeof out.properties === "object" && out.additionalProperties === undefined) out.additionalProperties = false;
  return out;
}

/** The fields an input takes at a path ("gasTopUp", "items.0"); of every variant where there are several. */
export function fieldsAt(shape: Shape, path: readonly PropertyKey[]): string[] {
  const variants = (n: JsonNode): JsonNode[] => [n, ...[...(n.anyOf ?? []), ...(n.oneOf ?? [])].flatMap(variants)];
  let nodes = variants(z.toJSONSchema(z.object(shape), { io: "input", unrepresentable: "any", reused: "inline" }) as JsonNode);
  for (const step of path)
    nodes = nodes
      .flatMap((n) => [n.properties?.[String(step)], typeof step === "number" || /^\d+$/.test(String(step)) ? n.items : undefined])
      .flatMap((n) => (n ? variants(n) : []));
  return [...new Set(nodes.flatMap((n) => Object.keys(n.properties ?? {})))];
}

/** "gasTopUp takes: enabled, refillMultiple", per place that has an unknown field. */
function taken(shape: Shape, places: readonly (readonly PropertyKey[])[]): string {
  const unique = new Map(places.map((p) => [p.join("."), p]));
  return [...unique].map(([name, path]) => `${name || "this tool"} takes: ${fieldsAt(shape, path).join(", ") || "none"}`).join("; ");
}

/** Whether a tool's text carries third-party values («…» or an <untrusted-data> block). */
const carriesUntrusted = (text: string) => text.includes(UNTRUSTED_OPEN) || text.includes("<untrusted-data>");

/**
 * Set in structuredContent when the result carries third-party text: a client that reads only the data sees the warning too.
 * Which fields are free text is said in each outputSchema's descriptions.
 */
export const UNTRUSTED_FIELD = "untrusted";

/** One line of warning, only when the text actually carries third-party values. */
export function withUntrustedNote(text: string): string {
  return carriesUntrusted(text) ? `${text}\n${UNTRUSTED_NOTE}` : text;
}

export function defineTool<S extends Shape>(def: ToolDef<S>): Tool {
  const schema = z.strictObject(def.inputSchema);
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    inputSchema: def.inputSchema,
    ...(def.outputSchema ? { outputSchema: { ...def.outputSchema, [UNTRUSTED_FIELD]: z.string().optional().describe(UNTRUSTED_NOTE) } } : {}),
    annotations: def.annotations,
    scope: def.scope ?? (def.annotations.readOnlyHint ? "read" : "admin"),
    async call(rawArgs, ctx) {
      const parsed = schema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        const unknown = parsed.error.issues.filter((i) => i.code === "unrecognized_keys").map((i) => i.path);
        return errorResult(`Invalid arguments: ${issuesText(parsed.error)}`, {
          code: "invalid_arguments",
          nextAction: unknown.length
            ? `Nothing was done. Leave out the unknown fields; ${taken(def.inputSchema, unknown)}.`
            : "Fix the arguments as listed and call again.",
        });
      }
      const dropped = droppedFields(rawArgs ?? {}, parsed.data);
      if (dropped.length > 0) {
        return errorResult(`Invalid arguments: unknown field ${dropped.join(", ")}`, {
          code: "invalid_arguments",
          nextAction: `Nothing was done. Fix or leave out the fields named; ${taken(
            def.inputSchema,
            dropped.map((d) => d.split(".").slice(0, -1)),
          )}.`,
        });
      }
      try {
        const out = await def.run(parsed.data, ctx);
        const marked = !def.forPeople && carriesUntrusted(out.text);
        const data = marked ? { ...out.data, [UNTRUSTED_FIELD]: UNTRUSTED_NOTE } : out.data;
        return { content: [{ type: "text", text: marked ? withUntrustedNote(out.text) : out.text }], structuredContent: data };
      } catch (error) {
        if (error instanceof DiversifyApiError) {
          // A write that can't be repeated safely (it may have gone through before the answer was lost) is never "retry it":
          // the agent reads the state first.
          const unsure =
            error.sent && !def.annotations.readOnlyHint && !def.annotations.idempotentHint && ["timeout", "network", "server"].includes(error.kind);
          if (unsure) {
            return errorResult(error.message, {
              code: error.code ?? error.kind,
              kind: error.kind,
              status: error.status,
              retryable: false,
              nextAction: "It may have gone through. Do not call it again: read the state (list_executions, get_strategy, get_run_status) and tell the owner.",
              dvfCode: null,
            });
          }
          return errorResult(error.message, {
            code: error.code ?? error.kind,
            kind: error.kind,
            status: error.status,
            retryable: error.retryable,
            nextAction: error.nextAction,
            nextRetryAt: error.nextRetryAt,
            dvfCode: dvfCodeOf(error),
            sent: error.sent,
          });
        }
        if (error instanceof ToolError) return errorResult(error.message, { code: "invalid_input", nextAction: error.nextAction });
        return errorResult(`Unexpected error: ${error instanceof Error ? error.message : String(error)}`, { code: "unexpected" });
      }
    },
  };
}

// ---------- annotations ----------

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Adds something new; repeating it adds another. */
export const ADDS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Replaces or removes existing configuration, or spends money. */
export const CHANGES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
/** Changes something but can be repeated or undone without loss. */
export const SAFE_WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Signs and sends transactions to a chain (in live mode, real funds): reaches beyond the engine. */
export const SPENDS: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
/** Spends, but bound to an idempotency key: the same call again returns what the first one did. */
export const SENDS: ToolAnnotations = { ...SPENDS, idempotentHint: true };

// ---------- asset lookup (symbols and decimals for readable amounts) ----------

export type AssetResolver = (refs: ReadonlyArray<{ chain: ChainKey; asset: string }>) => Promise<AssetLookup>;

/** Two full baskets (a basket's tokens and their alternatives); the tokens of a longer answer are named by later calls. */
const MAX_LOOKUPS_PER_CALL = 2 * MAX_BASKET_ITEMS;
/** Lookups sent at once: the engine reads an unknown token from its chain, and 60 at once were a burst on its RPC. */
const LOOKUPS_AT_ONCE = 6;

export function tokenPath(chain: ChainKey, address: string): string {
  return `/api/tokens/${chain}/${encodeURIComponent(normalizeAsset(chain, address))}`;
}

/**
 * Resolves token symbols and decimals through GET /api/tokens/:chain/:address. A token that cannot be
 * looked up only means its amounts are shown as raw base units. Successful lookups are cached.
 */
export function createAssetResolver(api: DiversifyClient): AssetResolver {
  const known = new Map<string, AssetInfo>();
  const keyOf = (chain: ChainKey, asset: string) => `${chain}:${normalizeAsset(chain, asset)}`;

  return async (refs) => {
    const missing = new Map<string, { chain: ChainKey; asset: string }>();
    for (const ref of refs) {
      const key = keyOf(ref.chain, ref.asset);
      if (ref.asset !== NATIVE && !known.has(key)) missing.set(key, ref);
    }
    const queue = [...missing].slice(0, MAX_LOOKUPS_PER_CALL);
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [key, ref] = next;
        try {
          const token = await api.get(tokenPath(ref.chain, ref.asset), Token);
          known.set(key, { symbol: untrusted(token.symbol, 24), decimals: token.decimals });
        } catch {
          // Unknown or unreachable token: its amounts are shown in raw base units.
        }
      }
    };
    await Promise.all(Array.from({ length: LOOKUPS_AT_ONCE }, worker));
    return (chain, asset) => (asset === NATIVE ? nativeInfo(chain) : (known.get(keyOf(chain, asset)) ?? null));
  };
}

export function createToolContext(api: DiversifyClient): ToolContext {
  return { api, resolveAssets: createAssetResolver(api) };
}

export async function findWallet(api: DiversifyClient, walletId: string): Promise<z.output<typeof Wallet>> {
  const wallets = await api.get("/api/wallets", z.array(Wallet));
  const wallet = wallets.find((w) => w.id === walletId);
  if (!wallet) throw new ToolError(`No wallet with id ${walletId}. Use list_wallets to see ids.`);
  return wallet;
}

/** Accepts a human amount ("0.25") or exact base units, never both, and returns base units. */
export function toBaseUnits(input: { amount?: string | undefined; amountBaseUnits?: string | undefined }, info: AssetInfo | null, asset: string): string {
  if (input.amount !== undefined && input.amountBaseUnits !== undefined) {
    throw new ToolError("Pass either amount or amountBaseUnits, not both.");
  }
  let base: string;
  if (input.amountBaseUnits !== undefined) {
    base = input.amountBaseUnits;
  } else if (input.amount !== undefined) {
    if (!info) {
      throw new ToolError(`Cannot convert amount: the decimals of ${asset} are unknown (token not in the catalog). Pass amountBaseUnits instead.`);
    }
    // parseUnits drops commas as thousands separators: "0,25", as half the world writes it, would be 25.
    if (input.amount.includes(","))
      throw new ToolError(`"${input.amount}" has a comma: write a decimal point and no thousands separators, e.g. 0.25 or 1250.5.`);
    try {
      base = parseUnits(input.amount, info.decimals).toString();
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : "Invalid amount");
    }
  } else {
    throw new ToolError('Provide amount (human units, e.g. "0.25") or amountBaseUnits (integer in base units).');
  }
  if (BigInt(base) === 0n) throw new ToolError("The amount must be greater than zero.");
  return base;
}

/** An amount of free wallet money: base units unless `unit` says otherwise, or "max". `chainOf` is asked only when it has to be converted. */
export async function payAmount(
  { amount, unit }: { amount: string; unit: "base" | "token" },
  asset: string,
  chainOf: () => Promise<ChainKey>,
  resolveAssets: AssetResolver,
): Promise<string> {
  if (amount === "max") return amount;
  if (unit === "base") {
    if (amount.includes(".")) throw new ToolError(`${amount} is not a whole number of base units.`, 'Pass unit "token" for an amount in whole tokens.');
    return amount;
  }
  const chain = await chainOf();
  const info = (await resolveAssets([{ chain, asset }]))(chain, asset);
  // The lookup doesn't say why it found nothing, so neither does this.
  if (!info)
    throw new ToolError(
      `Cannot convert ${amount}: the decimals of ${asset} on ${chain} could not be read (not a token of the catalog, or the engine did not answer). Nothing was sent.`,
      'Check the address with search_tokens and repeat, or pass the amount in base units with unit "base".',
    );
  return toBaseUnits({ amount }, info, asset);
}

/** The server pages deposits and executions as { items, total }; a bare array is accepted too. */
export const pageOf = <T extends z.ZodType>(item: T) =>
  z
    .union([z.array(item), z.object({ items: z.array(item), total: z.number().optional() })])
    .transform((v) => (Array.isArray(v) ? { items: v, total: v.length } : { items: v.items, total: v.total ?? v.items.length }));

// ---------- shared input fields ----------

export const limitField = (fallback: number, max: number) =>
  z.number().int().min(1).max(max).default(fallback).describe(`Maximum number of rows to return (1-${max}, default ${fallback}).`);

export const amountFields = {
  amount: z.string().min(1).optional().describe('Amount in human units, e.g. "0.25". Converted with the asset\'s decimals. Use this or amountBaseUnits.'),
  amountBaseUnits: BaseUnits.optional().describe("Exact amount as an integer in base units (wei, lamports, token units). Use this or amount."),
};

/** What payAmount reads. */
export const payAmountFields = {
  amount: z
    .string()
    .regex(/^(\d+(\.\d+)?|max)$/)
    .describe('Base units of the asset (or whole tokens with unit "token"), or "max" for all of it free on the wallet.'),
  unit: z.enum(["base", "token"]).default("base").describe('How amount is written: "token" reads "50" as 50 USDC, "base" (default) as 0.00005.'),
};

export const assetField = (what: string) =>
  z.string().min(1).max(64).describe(`${what}: the string "native" for the chain's coin (ETH, BNB, SOL) or a token contract/mint address.`);

export const idField = (what: string) => z.string().min(1).max(100).describe(`${what} id as returned by the list tools.`);

export const addressField = z
  .string()
  .min(20, "must be the token's address, not its symbol: search_tokens finds it")
  .max(64)
  .describe("Token contract or mint address.");
