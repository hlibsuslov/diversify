import { AddressBookEntry, Balance, BridgeOp, ChainStatus, formatUnits, Token, TransferRequest, Wallet, WalletResiduals } from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../../client.ts";
import { safeText } from "../../format.ts";
import type { Command } from "../owner-commands.ts";
import { CliError, EXIT } from "../exit.ts";
import { valueText } from "../owner-commands.ts";

/** Something to pick instead of typing its id. Its texts are other people's data, already safe to print. */
export interface Choice {
  value: unknown;
  label: string;
  note?: string;
  /** Other arguments that come with it (the hash of the plan that was looked at). */
  also?: Record<string, unknown>;
  /** What the owner should read before agreeing. */
  detail?: string;
  /** An amount typed in whole units and already in base units here: nothing may convert it again. */
  converted?: boolean;
}
export type Load = (api: DiversifyClient, args: Record<string, unknown>) => Promise<Choice[]>;

// As long as the engine lets a name be: a cut one would not be found when typed in full.
const one = (text: unknown, max = 80): string => safeText(String(text ?? ""), max);
const record = z.looseObject({});
type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => {
  const list = Array.isArray(value) ? value : (value as { items?: unknown }).items;
  return z.array(record).parse(list ?? []);
};
/** A list the picker needs only a name and an id of. */
const list =
  (
    path: string,
    name: (r: Row) => unknown,
    note: (r: Row) => unknown,
    more: (r: Row) => Partial<Choice> = () => ({}),
    id: (r: Row) => unknown = (r) => r.id,
  ): Load =>
  async (api) =>
    rows(await api.get(path, z.unknown())).map((r) => ({ value: id(r), label: one(name(r)), note: one(note(r), 100), ...more(r) }));

/** What picking a strategy needs of it. */
const Named = z.looseObject({ id: z.string(), name: z.string(), enabled: z.boolean(), walletId: z.string() });

export const wallets: Load = async (api) =>
  (await api.get("/api/wallets", z.array(Wallet))).map((w) => ({ value: w.id, label: one(w.label), note: `${w.chain} ${one(w.address, 64)}` }));
const strategies: Load = async (api) =>
  (await api.get("/api/strategies", z.array(Named))).map((s) => ({ value: s.id, label: one(s.name), note: s.enabled ? "on" : "off" }));
const baskets = list(
  "/api/baskets",
  (b) => b.name,
  (b) => b.chain,
);
const bridges: Load = async (api) =>
  (await api.get("/api/crosschain/bridges", z.array(BridgeOp))).map((b) => ({
    value: b.id,
    label: `${b.sourceChain} -> ${b.destChain}`,
    note: `${b.state}, ${b.id.slice(0, 8)}`,
    also: { planHash: b.planHash },
    detail: valueText(b.plan),
  }));
const requests: Load = async (api) => {
  const [asked, own] = await Promise.all([api.get("/api/transfer-requests", z.array(TransferRequest)), api.get("/api/wallets", z.array(Wallet))]);
  const name = (id: string) => one(own.find((w) => w.id === id)?.label ?? id);
  return asked
    .filter((r) => r.status === "pending")
    .map((r) => ({
      value: r.id,
      label: `${name(r.fromWalletId)} -> ${name(r.toWalletId)}`,
      note: `${r.chain}, asked by ${one(r.requestedBy)}`,
      detail: valueText({ to: r.toAddress, assets: r.assets, note: r.note, askedBy: r.requestedBy }),
    }));
};
const runs = list(
  "/api/runs",
  (r) => r.id,
  (r) => r.status ?? r.state,
  (r) => ({ ...(typeof r.planHash === "string" && { also: { planHash: r.planHash } }), detail: valueText(r) }),
);
const executions = list(
  "/api/executions?limit=30",
  (e) => `${String(e.kind).replaceAll("_", " ")}, ${String(e.status)}`,
  (e) => `${String(e.createdAt).slice(0, 16)} ${e.usdValue === null ? "" : `$${Number(e.usdValue).toFixed(2)}`}`,
);
const chains: Load = async (api) =>
  (await api.get("/api/overview", z.object({ chains: z.array(ChainStatus) }))).chains
    .filter((c) => c.enabled)
    .map((c) => ({ value: c.key, label: c.key, note: c.name }));

/** The wallet a command is about: named, or its strategy's. */
async function walletOf(api: DiversifyClient, args: Record<string, unknown>): Promise<string | null> {
  if (typeof args.walletId === "string") return args.walletId;
  if (typeof args.strategyId !== "string") return null;
  return (await api.get("/api/strategies", z.array(Named))).find((s) => s.id === args.strategyId)?.walletId ?? null;
}

const APPROVALS: Record<string, readonly [field: string, load: Load]> = {
  approve_transfer: ["id", requests],
  approve_bridge: ["id", bridges],
  execute_run: ["runId", runs],
};
/**
 * What an approval by its id is an approval of: amounts, assets, the address. Money is not agreed to by an id alone, so what can't be
 * read can't be approved. Null: not an approval.
 */
export async function whatIsApproved(api: DiversifyClient, command: Pick<Command, "name">, args: Record<string, unknown>): Promise<string | null> {
  const known = APPROVALS[command.name];
  if (!known) return null;
  const [field, load] = known;
  const found = (await load(api, args)).find((c) => c.value === args[field]);
  if (!found?.detail)
    throw new CliError(
      EXIT.failed,
      "not_shown",
      "There is no such request waiting, so there is nothing to show you and nothing was approved.",
      "Look at what waits, then use its id.",
    );
  return [`${found.label}${found.note ? ` (${found.note})` : ""}`, found.detail].join("\n");
}

/** The decimals of an asset on that wallet, or null when they are not known. */
export async function decimalsOf(api: DiversifyClient, args: Record<string, unknown>): Promise<number | null> {
  const walletId = await walletOf(api, args);
  if (walletId === null) return null;
  const held = await api.get(`/api/wallets/${encodeURIComponent(walletId)}/balances`, z.array(Balance), { timeoutMs: 30_000 });
  return held.find((b) => sameAddress(b.asset, String(args.asset)))?.decimals ?? null;
}

/**
 * What a command may take its amount from: the free part of the asset chosen before, in the wallet chosen before. What is credited to
 * strategies is not free (ADR 0006), and may be more than all that is (then this is below zero). Null where it is not that wallet's.
 */
export async function freeOf(
  api: DiversifyClient,
  command: Command,
  args: Record<string, unknown>,
): Promise<{ amount: bigint; decimals: number; symbol: string } | null> {
  const field = HELD[command.name]?.[0];
  const walletId = field === undefined || typeof args[field] !== "string" ? null : await walletOf(api, args);
  if (walletId === null) return null;
  const held = await api.get(`/api/wallets/${encodeURIComponent(walletId)}/residuals`, WalletResiduals, { timeoutMs: 30_000 });
  const found = held.assets.find((b) => sameAddress(b.asset, String(args[field!])));
  return found ? { amount: BigInt(found.free), decimals: found.decimals, symbol: one(found.symbol, 20) } : null;
}

/** Hex addresses are the same in any case; those of Solana are not. */
export const sameAddress = (a: string, b: string): boolean => a === b || (a.startsWith("0x") && a.toLowerCase() === b.toLowerCase());

/** The assets of the wallet chosen before. */
const holdings: Load = async (api, args) => {
  const walletId = await walletOf(api, args);
  if (walletId === null) return [];
  const held = await api.get(`/api/wallets/${encodeURIComponent(walletId)}/balances`, z.array(Balance), { timeoutMs: 30_000 });
  return held
    .filter((b) => b.amount !== "0")
    .map((b) => ({
      value: b.asset,
      label: one(b.symbol ?? b.asset),
      // Two tokens can share a symbol: the address tells them apart.
      note: `holds ${b.decimals === null ? b.amount : formatUnits(BigInt(b.amount), b.decimals)}${b.usdValue === null ? "" : `, $${b.usdValue.toFixed(2)}`}${b.asset === "native" ? "" : `, ${one(b.asset, 64)}`}`,
    }));
};
/** Where a withdrawal may go without asking for the password: saved addresses and own wallets, on the sending wallet's chain. */
const recipients: Load = async (api, args) => {
  const [book, own] = await Promise.all([api.get("/api/address-book", z.array(AddressBookEntry)), api.get("/api/wallets", z.array(Wallet))]);
  const from = own.find((w) => w.id === args.walletId);
  const here = (x: { chain: string }) => from === undefined || x.chain === from.chain;
  return [
    ...book.filter(here).map((a) => ({ value: a.address, label: one(a.label), note: `${a.chain} ${one(a.address, 64)}` })),
    ...own
      .filter((w) => here(w) && w.id !== args.walletId)
      .map((w) => ({ value: w.address, label: one(w.label), note: `your wallet, ${w.chain} ${one(w.address, 64)}` })),
  ];
};

const FIELDS: Record<string, Load> = {
  strategyId: strategies,
  transferToStrategyId: strategies,
  basketId: baskets,
  walletId: wallets,
  sourceWalletId: wallets,
  destWalletId: wallets,
  fromWalletId: wallets,
  toWalletId: wallets,
  executionId: executions,
  runId: runs,
  transferId: bridges,
  chain: chains,
  depositChain: chains,
  sourceChain: chains,
};
const HELD: Record<string, readonly string[]> = {
  withdraw: ["asset"],
  estimate_withdrawal: ["asset"],
  trade: ["assetIn"],
  quote_swap: ["assetIn"],
  fund_strategy: ["asset"],
  prepare_run: ["asset"],
  preview_send: ["asset"],
};
const providers = list(
  "/api/providers",
  (p) => p.label,
  (p) => (p.source === "none" ? "not set" : `set in ${String(p.source)}`),
);
const apiKeys = list(
  "/api/api-keys",
  (k) => k.name,
  (k) => k.scope,
);
/** What `id` means to each command; test/cli-ui.test.ts fails for one that is missing. */
const IDS: Record<string, Load> = {
  delete_passkey: list(
    "/api/vault/passkeys",
    (p) => p.name ?? p.label ?? p.id,
    (p) => p.createdAt,
  ),
  set_address_icon: list(
    "/api/address-book",
    (a) => a.label,
    (a) => a.address,
  ),
  delete_address: list(
    "/api/address-book",
    (a) => a.label,
    (a) => a.address,
  ),
  approve_transfer: requests,
  reject_transfer: requests,
  approve_bridge: bridges,
  cancel_bridge: bridges,
  resume_bridge: bridges,
  requote_bridge: bridges,
  resolve_bridge: bridges,
  revoke_api_key: apiKeys,
  set_key_bounds: apiKeys,
  end_session: list(
    "/api/auth/sessions",
    (s) => s.userAgent ?? "unknown browser",
    (s) => `${s.current ? "this one, " : ""}seen ${String(s.lastSeenAt).slice(0, 16)}`,
  ),
  set_provider_key: providers,
  remove_provider_key: providers,
  test_provider: providers,
  get_activity_trace: executions,
};
/** Their ids come from a report, not from a list. */
export const TYPED_IDS = new Set(["dismiss_scan_gap"]);

export const sourceOf = (command: Command, field: string): Load | null => {
  if (field === "id") return IDS[command.name] ?? null;
  if (HELD[command.name]?.includes(field)) return holdings;
  if (field === "to" && command.name === "withdraw") return recipients;
  return FIELDS[field] ?? null;
};

/** Lists of things people gave no name to: a buy, a run or a transfer goes by its id, or is picked. A provider's id is a word already. */
const UNNAMED = new Set<Load>([executions, runs, bridges, requests, chains, providers]);
export const hasNames = (command: Command, field: string): boolean => {
  const source = /(?:Id|^id)$/.test(field) && !(command.name === "end_session") ? sourceOf(command, field) : null;
  return source !== null && !UNNAMED.has(source);
};

/** The names of the person's own wallets, baskets and strategies; what can't be read is left out. */
export const ownNames = async (api: DiversifyClient): Promise<Choice[]> =>
  (await Promise.all([wallets, baskets, strategies].map((load) => load(api, {}).catch(() => [])))).flat();

/** Everything "@" can name. */
export const mentions: Load = async (api, args) =>
  (
    await Promise.all(
      (
        [
          ["strategy", strategies],
          ["basket", baskets],
          ["wallet", wallets],
        ] as const
      ).map(async ([kind, load]) => (await load(api, args)).map((c) => ({ ...c, note: `${kind}${c.note ? `, ${c.note}` : ""}` }))),
    )
  ).flat();

/** Fields that name a token of the chosen chain: searched by name instead of typed as an address. */
export const isToken = (command: Command, field: string): boolean =>
  ["asset", "assetIn", "assetOut", "token"].includes(field) || (field === "address" && /token/.test(command.name));

export async function findTokens(api: DiversifyClient, query: string, chain: string | undefined): Promise<Choice[]> {
  const page = await api.get("/api/tokens", z.object({ items: z.array(Token) }), { query: { q: query, chain, limit: 12 } });
  return page.items.map((t) => ({
    value: t.address,
    label: one(t.symbol, 20),
    note: `${one(t.name, 40)}, ${t.chain} ${one(t.address, 64)}`,
    also: { chain: t.chain },
  }));
}
