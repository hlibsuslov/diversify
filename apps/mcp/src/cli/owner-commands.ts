import { randomUUID } from "node:crypto";
import {
  AddressBookCreate,
  AddressBookIconUpdate,
  ApiKeyCreate,
  BridgeOpCreate,
  BridgeOpRequote,
  BridgeOpResolve,
  ChainKey,
  CrossChainSettingsPatch,
  HistorySettings,
  DexId,
  KeyBoundsInput,
  LIVE_CONFIRM_PHRASE,
  PricingPolicyApply,
  RepairRequest,
  RpcTestRequest,
  SEND_GROUP_MAX,
  Sources,
  SourcesPatch,
  TelegramAvatarSet,
  TelegramPatch,
  TelegramProfile,
  TelegramSetup,
  TokenPatch,
  VaultBackup,
  VaultOwnerAction,
  VaultPrepare,
  WalletRole,
} from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";
import {
  addressField,
  amountFields,
  assetField,
  CHANGES,
  defineTool,
  findWallet,
  idField,
  READ_ONLY,
  SPENDS,
  toBaseUnits,
  ToolError,
  type Shape,
  type Tool,
  type ToolContext,
} from "../toolkit.ts";
import type { Consent } from "./consent.ts";
import { jsonText } from "./exit.ts";

/**
 * Everything the owner can do in the panel that no API key may: the CLI's own commands, for a terminal signed in with `diversify login`.
 * They are never MCP tools (test/cli-owner.test.ts), and the server refuses them to every key whatever the CLI does.
 */
export interface OwnerExtras {
  /** False only for `api`, which any key may use within its scope. */
  ownerOnly: boolean;
  consent: Consent | ((args: Record<string, unknown>) => Consent);
  levels: readonly Consent[];
  /** Arguments that are secrets: asked for without showing them, or read from stdin or a file; never typed on the command line. */
  secrets: readonly string[];
  /** Which of them this call needs up front. Others are asked for only when the server says so. */
  needs: (args: Record<string, unknown>) => readonly string[];
  /** New passwords: typed twice. */
  twice: readonly string[];
  /** Texts that may come from a file (@file) or stdin (-). */
  files: readonly string[];
  /** Repeating it makes another one, so a lost answer is not "try later". */
  adds: boolean;
  /** The answer is itself a secret: shown once, and not kept on the screen by the interactive mode. */
  reveals: boolean;
  /** What the owner should know before agreeing. */
  warning: string | null;
  /** Words to type instead of a plain yes. */
  phrase: ((args: Record<string, unknown>) => string | null) | null;
  /** The request as it would go out, without its secrets. */
  preview: (args: Record<string, unknown>, ctx: ToolContext) => Promise<Request>;
}
export type Command = Tool & {
  owner?: OwnerExtras;
  /** For a command whose answer is itself a yes or a no (plan, check): the exit code that says it. */
  exit?: (data: Record<string, unknown>) => number;
};

export interface Request {
  method: Method;
  path: string;
  query?: Record<string, string> | undefined;
  body?: unknown;
}
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Spec<S extends Shape> {
  name: string;
  title: string;
  /** More than the title says, when there is more to say. */
  about?: string;
  /** ":id" parts are filled from the arguments of the same name; the other arguments are the body (GET: the query). */
  route: `${Method} /api/${string}`;
  input?: S;
  consent?: OwnerExtras["consent"];
  levels?: readonly Consent[];
  secrets?: readonly (keyof S & string)[];
  needs?: OwnerExtras["needs"];
  twice?: readonly string[];
  files?: readonly (keyof S & string)[];
  adds?: boolean;
  reveals?: boolean;
  warning?: string;
  phrase?: OwnerExtras["phrase"];
  body?: (args: z.output<z.ZodObject<S>>, ctx: ToolContext) => unknown;
  /** Said instead of the answer, where the answer says less. */
  done?: string;
  /** The answer as text, where the common form would spoil it. */
  say?: (answer: unknown) => string;
}

const MAX_ROWS = 50;

/** Any JSON answer as lines a person can read. Text in it is somebody's data: one line, no control characters. */
export function valueText(value: unknown, indent = ""): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return safeText(value, 2_000) || '""';
  if (typeof value !== "object") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "none";
    if (value.every((v) => typeof v !== "object" || v === null)) return value.map((v) => valueText(v)).join(", ");
    const rows = value.slice(0, MAX_ROWS).map((v) => `${indent}- ${valueText(v, `${indent}  `).trimStart()}`);
    return `\n${rows.join("\n")}${value.length > MAX_ROWS ? `\n${indent}… ${value.length - MAX_ROWS} more (--json has them all)` : ""}`;
  }
  const lines = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => {
      const text = valueText(v, `${indent}  `);
      const nested = typeof v === "object" && v !== null && !Array.isArray(v) && text !== "none";
      return `${indent}${k}:${nested ? "\n" : text.startsWith("\n") ? "" : " "}${text}`;
    });
  return lines.length ? lines.join("\n") : "none";
}

function command<S extends Shape>(spec: Spec<S>): Command {
  const [method, route] = spec.route.split(" ") as [Method, string];
  const input = spec.input ?? ({} as S);
  const inPath = new Set([...route.matchAll(/:(\w+)/g)].map((m) => m[1]!));
  const secrets = spec.secrets ?? [];
  const build = async (args: z.output<z.ZodObject<S>>, ctx: ToolContext): Promise<Request> => {
    const given = args as Record<string, unknown>;
    const path = route.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(String(given[k])));
    const rest = Object.fromEntries(Object.entries(given).filter(([k, v]) => !inPath.has(k) && v !== undefined));
    if (method === "GET") return { method, path, query: Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, String(v)])) };
    const body = spec.body ? await spec.body(args, ctx) : rest;
    // A DELETE goes without a body unless it has something to say (the master password).
    return { method, path, body: method === "DELETE" && Object.keys(body as object).length === 0 ? undefined : body };
  };
  const levels: readonly Consent[] = spec.levels ?? [typeof spec.consent === "string" ? spec.consent : method === "GET" ? "none" : "confirm"];
  const tool = defineTool({
    name: spec.name,
    title: spec.title,
    description: spec.about ?? `${spec.title}.`,
    inputSchema: input,
    forPeople: true,
    annotations: method === "GET" ? READ_ONLY : levels.includes("spend") ? SPENDS : CHANGES,
    scope: "full",
    async run(args, ctx) {
      const answer = await send(ctx.api, await build(args, ctx));
      return {
        text: spec.done ?? spec.say?.(answer) ?? valueText(answer).trim(),
        data: Array.isArray(answer) ? { items: answer } : ((answer ?? {}) as Record<string, unknown>),
      };
    },
  });
  return {
    ...tool,
    owner: {
      ownerOnly: true,
      consent: spec.consent ?? levels[0]!,
      levels,
      secrets,
      needs: spec.needs ?? (() => secrets.filter((s) => !input[s]!.safeParse(undefined).success)),
      twice: spec.twice ?? [],
      files: spec.files ?? [],
      adds: spec.adds ?? false,
      reveals: spec.reveals ?? false,
      warning: spec.warning ?? null,
      phrase: spec.phrase ?? null,
      preview: async (args, ctx) => {
        const open = Object.fromEntries(Object.entries(args).filter(([k]) => !secrets.includes(k)));
        const parsed = z.object(Object.fromEntries(Object.entries(input).filter(([k]) => !secrets.includes(k)))).parse(open);
        return build(parsed as z.output<z.ZodObject<S>>, ctx);
      },
    },
  };
}

export function send(api: DiversifyClient, r: Request): Promise<unknown> {
  // An owner's request can wait for a chain (a withdrawal reads balances in the wallet's turn).
  const opts = { timeoutMs: 60_000 };
  switch (r.method) {
    case "GET":
      return api.get(r.path, z.unknown(), { ...opts, ...(r.query && { query: r.query }) });
    case "DELETE":
      return api.delete(r.path, z.unknown(), { ...opts, body: r.body });
    case "POST":
      return api.post(r.path, r.body, z.unknown(), opts);
    case "PUT":
      return api.put(r.path, r.body, z.unknown(), opts);
    case "PATCH":
      return api.patch(r.path, r.body, z.unknown(), opts);
  }
}

/** What Circle's bridge moves: its own USDC, 6 decimals on every chain it serves (packages/shared/src/crosschain.ts). */
const USDC = { symbol: "USDC", decimals: 6 };
const queued = (answer: unknown): string => {
  const e = answer as { id?: unknown; status?: unknown; mode?: unknown };
  return `Accepted${e.mode === "paper" ? " (test, nothing real is sent)" : ""}: ${safeText(String(e.status), 40)}. list-executions shows how it ends. [id ${safeText(String(e.id), 64)}]`;
};
const secret = (what: string, min = 1) => z.string().min(min).describe(what);
const password = secret("The master password.");
const passwordIfAsked = password.optional();
const newPassword = secret("The new master password, 12 characters or more.", 12);
const walletLabel = z.string().min(1).max(64).describe("The wallet's name.");
const chain = ChainKey.describe("Network.");
const key = z.string().min(8).max(100).optional().describe("Repeating the call with the same key returns the first result instead of doing it twice.");

/** The bounds of one key (ADR 0020). */
const bounds = {
  strategies: KeyBoundsInput.shape.strategies.describe(
    "Ids of the only strategies it may change, fund or run; one it creates joins them. []: only those it creates.",
  ),
  dailyBuyUsd: KeyBoundsInput.shape.dailyBuyUsd.describe(
    "Its own limit for buying, USD in any 24 hours, under the one all keys share. Scheduled buys of its strategies are not counted.",
  ),
  dailySendUsd: KeyBoundsInput.shape.dailySendUsd.describe("Its own limit for sends, USD in any 24 hours."),
  expiresAt: KeyBoundsInput.shape.expiresAt.describe("When it ends, as 2027-03-01T00:00:00Z."),
};

/** Amount in human units with the asset's own decimals, as the MCP tools read it. */
async function baseUnits(
  args: { walletId: string; amount?: string | undefined; amountBaseUnits?: string | undefined },
  asset: string,
  ctx: ToolContext,
): Promise<string> {
  const wallet = await findWallet(ctx.api, args.walletId);
  const lookup = await ctx.resolveAssets([{ chain: wallet.chain, asset }]);
  return toBaseUnits(args, lookup(wallet.chain, asset), asset);
}

const recipientFields = {
  to: z.string().min(20).describe("The recipient's address."),
  newAddress: z.boolean().optional().describe("The recipient is not in the address book yet: add it, with the master password."),
  saveAs: z.string().min(1).max(64).optional().describe("With newAddress: its name in the address book."),
  spendCommitted: z.boolean().optional().describe("Take money credited to strategies too, when the free balance is not enough. Live mode only."),
};

function recipientConsent(a: {
  newAddress?: boolean | undefined;
  saveAs?: string | undefined;
  spendCommitted?: boolean | undefined;
  password?: string | undefined;
}) {
  if (a.saveAs && !a.newAddress) throw new ToolError("saveAs goes with newAddress.");
  // The engine sends only to saved addresses (executor.ts recipientAllowed): one without a name would be accepted and then fail.
  if (a.newAddress && !a.saveAs) throw new ToolError("A new address is saved in the address book: give it a name with saveAs.");
  return {
    ...(a.newAddress && { confirmNewAddress: { ...(a.password && { password: a.password }), ...(a.saveAs && { saveAs: a.saveAs }) } }),
    ...(a.spendCommitted && { spendCommitted: { ...(a.password && { password: a.password }) } }),
  };
}

const assetsToSend = z
  .array(z.string().min(1))
  .min(1)
  .max(SEND_GROUP_MAX)
  .describe('What to send, one each: a token address or "native", with an amount after "=" ("native=0.25"). Without an amount: all of it that is free.');

const itemsToSend = (walletId: string, assets: readonly string[], ctx: ToolContext) =>
  Promise.all(
    assets.map(async (text) => {
      const [asset = "", amount] = text.split("=");
      return { asset, amount: amount === undefined ? "max" : await baseUnits({ walletId, amount }, asset, ctx) };
    }),
  );

/** API keys: who else gets in, and what each may spend. */
function keyCommands(): Command[] {
  return [
    command({ name: "list_api_keys", title: "API keys", route: "GET /api/api-keys" }),
    command({
      name: "create_api_key",
      title: "Create an API key",
      about: "Create an API key, with bounds of its own if you give any. It is shown once. A full key needs the master password.",
      route: "POST /api/api-keys",
      input: {
        name: ApiKeyCreate.shape.name.describe("What it is for."),
        scope: ApiKeyCreate.shape.scope.describe("What it may do."),
        ...bounds,
        password: passwordIfAsked,
      },
      body: ({ name, scope, password, ...own }) => ({ name, scope, password, ...(Object.keys(own).length > 0 && { bounds: own }) }),
      secrets: ["password"],
      needs: (a) => (a.scope === "full" ? ["password"] : []),
      reveals: true,
    }),
    command({
      name: "set_key_bounds",
      title: "Bounds of one API key",
      about: "Change what one API key is held to. What you leave out stays; null takes a bound off. Widening a full key needs the master password.",
      route: "PATCH /api/api-keys/:id",
      input: { id: idField("API key"), ...bounds, password: passwordIfAsked },
      secrets: ["password"],
      body: ({ id: _, password, ...own }) => ({ bounds: own, password }),
      done: "Saved.",
    }),
    command({ name: "revoke_api_key", title: "Revoke an API key", route: "DELETE /api/api-keys/:id", input: { id: idField("API key") }, done: "Revoked." }),
    command({
      name: "set_key_send_limit",
      title: "Daily limit for what keys may send",
      route: "PATCH /api/settings/key-sends",
      input: { dailyUsd: z.number().min(0).max(1_000_000).describe("USD in any 24 hours, all keys together; 0 stops them."), password: passwordIfAsked },
      secrets: ["password"],
      done: "Saved.",
    }),
    command({
      name: "set_key_buy_limit",
      title: "Daily limit for what keys may buy",
      route: "PATCH /api/settings/key-buys",
      input: { dailyUsd: z.number().min(0).max(1_000_000).describe("USD in any 24 hours, all keys together; 0 stops them."), password: passwordIfAsked },
      secrets: ["password"],
      done: "Saved.",
    }),
  ];
}

function telegramCommands(): Command[] {
  return [
    command({ name: "get_telegram", title: "Telegram bot: state and reports", route: "GET /api/integrations/telegram" }),
    command({
      name: "connect_telegram",
      title: "Connect a Telegram bot",
      route: "PUT /api/integrations/telegram",
      input: {
        botToken: secret("The bot's token from @BotFather."),
        ownerUsername: TelegramSetup.shape.ownerUsername.describe("Your Telegram username."),
        notifications: TelegramSetup.shape.notifications.describe("Which reports to send."),
        password,
      },
      secrets: ["botToken", "password"],
    }),
    command({
      name: "update_telegram",
      title: "Change the Telegram reports",
      route: "PATCH /api/integrations/telegram",
      input: {
        ownerUsername: TelegramPatch.shape.ownerUsername.describe("Your Telegram username."),
        notifications: TelegramPatch.shape.notifications.describe("Which reports to send."),
      },
    }),
    command({
      name: "rebind_telegram",
      title: "Bind the bot to another chat",
      route: "POST /api/integrations/telegram/rebind",
      input: { password },
      secrets: ["password"],
    }),
    command({ name: "test_telegram", title: "Send a test message to Telegram", route: "POST /api/integrations/telegram/test", consent: "none", done: "Sent." }),
    command({ name: "disconnect_telegram", title: "Disconnect the Telegram bot", route: "DELETE /api/integrations/telegram" }),
    command({ name: "get_telegram_profile", title: "The Telegram bot's name and texts", route: "GET /api/integrations/telegram/profile" }),
    command({
      name: "set_telegram_profile",
      title: "Change the Telegram bot's name and texts",
      route: "PUT /api/integrations/telegram/profile",
      input: {
        name: TelegramProfile.shape.name.describe("The bot's name."),
        about: TelegramProfile.shape.about.describe("Its About line."),
        description: TelegramProfile.shape.description.describe("Shown in an empty chat."),
      },
    }),
    command({
      name: "set_telegram_picture",
      title: "Give the Telegram bot a mascot picture",
      route: "PUT /api/integrations/telegram/avatar",
      input: {
        avatar: TelegramAvatarSet.shape.avatar.describe("Which mascot."),
        background: TelegramAvatarSet.shape.background.describe("The ground it stands on."),
      },
    }),
    command({ name: "remove_telegram_picture", title: "Remove the Telegram bot's picture", route: "DELETE /api/integrations/telegram/avatar" }),
  ];
}

export function ownerCommands(): Command[] {
  return [
    // ---------- vault ----------
    command({ name: "get_vault", title: "Vault: open or locked, phrase, wallets", route: "GET /api/vault" }),
    command({
      name: "unlock_vault",
      title: "Unlock the vault",
      route: "POST /api/vault/unlock",
      input: { password },
      secrets: ["password"],
      consent: "none",
      done: "The vault is open.",
    }),
    command({
      name: "lock_vault",
      title: "Lock the vault",
      about: "Lock the vault: nothing is signed until it is unlocked again.",
      route: "POST /api/vault/lock",
      done: "The vault is locked.",
    }),
    command({
      name: "create_vault",
      title: "Create the vault with a master password",
      route: "POST /api/vault/init",
      input: { password: newPassword },
      secrets: ["password"],
      twice: ["password"],
      done: "The vault is ready.",
    }),
    command({
      name: "change_master_password",
      title: "Change the master password",
      route: "POST /api/vault/password",
      input: { current: password, next: newPassword },
      secrets: ["current", "next"],
      twice: ["next"],
      done: "The master password is changed.",
    }),
    command({
      name: "create_seed_phrase",
      title: "Create the recovery phrase",
      about: "Create the recovery phrase. It is shown once: write it down, then confirm-seed-backup.",
      route: "POST /api/vault/seed",
      input: {
        words: z
          .union([z.literal(12), z.literal(24)])
          .default(24)
          .describe("12 or 24 words."),
      },
      body: ({ words }) => ({ mode: "generate", words }),
      reveals: true,
    }),
    command({
      name: "import_seed_phrase",
      title: "Import a recovery phrase",
      route: "POST /api/vault/seed",
      input: { mnemonic: secret("The phrase, words separated by spaces.", 20) },
      secrets: ["mnemonic"],
      body: ({ mnemonic }) => ({ mode: "import", ...(mnemonic && { mnemonic: mnemonic.trim().split(/\s+/).join(" ") }) }),
      done: "The phrase is imported.",
    }),
    command({ name: "confirm_seed_backup", title: "Confirm the phrase is written down", route: "POST /api/vault/seed/confirm-backup", done: "Noted." }),
    command({
      name: "reveal_seed_phrase",
      title: "Show the recovery phrase",
      about: "Show the recovery phrase. Whoever reads it owns every wallet made from it.",
      route: "POST /api/vault/seed/reveal",
      input: { password },
      secrets: ["password"],
      reveals: true,
    }),
    command({
      name: "backup_vault",
      title: "Encrypted backup of the vault",
      about: "Encrypted backup of the vault, useless without the master password. Save it with --out <file>.",
      // As JSON in every form: a shortened one could never be restored.
      say: (answer) => jsonText(answer),
      route: "POST /api/vault/backup",
      input: { password },
      secrets: ["password"],
      consent: "none",
    }),
    command({
      name: "restore_vault",
      title: "Restore the vault from a backup",
      route: "POST /api/vault/restore",
      input: { backup: VaultBackup.describe("The backup file: --backup @file.json."), password: secret("The backup's master password.") },
      secrets: ["password"],
      done: "The vault is restored.",
    }),
    command({ name: "list_passkeys", title: "Passkeys that open the vault", route: "GET /api/vault/passkeys" }),
    command({ name: "delete_passkey", title: "Remove a passkey", route: "DELETE /api/vault/passkeys/:id", input: { id: idField("Passkey") } }),

    // ---------- wallets and money out ----------
    command({
      name: "withdraw",
      title: "Send from a wallet to an address",
      about:
        "Send from a wallet to an address: its free balance, and with --spend-committed also money credited to strategies (master password). An address outside the address book needs --new-address, a name to save it under (--save-as) and the master password.",
      route: "POST /api/withdraw",
      consent: "spend",
      input: {
        walletId: idField("Wallet"),
        asset: assetField("What to send"),
        ...amountFields,
        ...recipientFields,
        idempotencyKey: key,
        password: passwordIfAsked,
      },
      secrets: ["password"],
      needs: (a) => (a.newAddress || a.spendCommitted ? ["password"] : []),
      say: queued,
      body: async (a, ctx) => ({
        walletId: a.walletId,
        asset: a.asset,
        amount: await baseUnits(a, a.asset, ctx),
        to: a.to,
        confirm: true,
        idempotencyKey: a.idempotencyKey ?? randomUUID(),
        ...recipientConsent(a),
      }),
    }),
    command({
      name: "withdraw_many",
      title: "Send several assets from a wallet at once",
      about:
        "Send several assets from a wallet to one address, together: far quicker than one by one. What can't be sent is listed with its reason and the rest goes. The address and --spend-committed work as in withdraw.",
      route: "POST /api/withdraw/group",
      consent: "spend",
      input: { walletId: idField("Wallet"), assets: assetsToSend, ...recipientFields, idempotencyKey: key, password: passwordIfAsked },
      secrets: ["password"],
      needs: (a) => (a.newAddress || a.spendCommitted ? ["password"] : []),
      body: async (a, ctx) => ({
        walletId: a.walletId,
        to: a.to,
        items: await itemsToSend(a.walletId, a.assets, ctx),
        confirm: true,
        groupId: a.idempotencyKey ?? randomUUID(),
        ...recipientConsent(a),
      }),
    }),
    command({
      name: "estimate_withdraw_many",
      title: "Fee, time and refusals of a send of several assets",
      route: "POST /api/withdraw/group/estimate",
      consent: "none",
      input: { walletId: idField("Wallet"), assets: assetsToSend, to: recipientFields.to },
      body: async (a, ctx) => ({ walletId: a.walletId, to: a.to, items: await itemsToSend(a.walletId, a.assets, ctx) }),
    }),
    command({
      name: "estimate_withdrawal",
      title: "Most a wallet can send, and the fee",
      route: "GET /api/wallets/:walletId/withdraw-estimate",
      input: { walletId: idField("Wallet"), asset: assetField("What to send"), to: z.string().min(20).optional().describe("The recipient.") },
    }),
    command({
      name: "trade",
      title: "Buy or swap now from a wallet",
      about: "Buy or swap now from a wallet's free balance. quote-swap shows the price first.",
      route: "POST /api/trade/execute",
      consent: "spend",
      input: {
        walletId: idField("Wallet"),
        assetIn: assetField("What to pay with"),
        assetOut: assetField("What to buy"),
        ...amountFields,
        slippageBps: z.number().int().min(1).max(5_000).default(100).describe("Most the price may move, in hundredths of a percent."),
        dex: z
          .union([z.literal("auto"), DexId])
          .default("auto")
          .describe("Venue; auto takes the best quote."),
        to: z.string().min(20).optional().describe("Pay the bought asset to this address of the address book instead of keeping it."),
        delivery: z
          .enum(["direct_or_defer", "direct_or_forward"])
          .optional()
          .describe("With to: refuse a route that can't deliver directly, or send it on after."),
      },
      say: queued,
      body: async ({ amount, amountBaseUnits, ...a }, ctx) => ({
        ...a,
        amountIn: await baseUnits({ walletId: a.walletId, amount, amountBaseUnits }, a.assetIn, ctx),
        confirm: true,
      }),
    }),
    command({
      name: "create_wallet",
      title: "New wallet with a key of its own",
      about: "New wallet with a random key that the recovery phrase does not cover: back it up. derive-wallet makes one from the phrase.",
      route: "POST /api/wallets",
      input: { chain, label: walletLabel, role: WalletRole.default("deposit").describe("Deposit wallet or vault.") },
      body: (a) => ({ mode: "generate", ...a }),
    }),
    command({
      name: "import_wallet",
      title: "Import a private key",
      route: "POST /api/wallets",
      input: {
        chain,
        label: walletLabel,
        role: WalletRole.default("deposit").describe("Deposit wallet or vault."),
        privateKey: secret("EVM: 0x hex. Solana: base58 or a JSON byte array.", 32),
      },
      secrets: ["privateKey"],
      body: (a) => ({ mode: "import", ...a }),
    }),
    command({
      name: "watch_wallet",
      title: "Watch an address without its key",
      route: "POST /api/wallets",
      input: { chain, label: walletLabel, role: WalletRole.default("deposit").describe("Deposit wallet or vault."), address: addressField },
      body: (a) => ({ mode: "watch", ...a }),
    }),
    command({
      name: "update_wallet",
      title: "Rename a wallet, switch it on or off",
      route: "PATCH /api/wallets/:walletId",
      input: { walletId: idField("Wallet"), label: walletLabel.optional(), enabled: z.boolean().optional().describe("Whether the engine uses it.") },
    }),
    command({
      name: "delete_wallet",
      title: "Delete a wallet",
      route: "DELETE /api/wallets/:walletId",
      input: {
        walletId: idField("Wallet"),
        transactionsChecked: z.boolean().optional().describe("You checked the transactions a refusal listed, on an explorer: none of them can still land."),
      },
      // routes-trading.ts deletes the key without asking for the password.
      warning: "Its private key is deleted too. Without a backup, or a recovery phrase that covers it, what the wallet holds is lost for good.",
      done: "Deleted.",
    }),
    command({
      name: "reveal_private_key",
      title: "Show a wallet's private key",
      about: "Show a wallet's private key. Whoever reads it owns the wallet.",
      route: "POST /api/wallets/:walletId/reveal",
      input: { walletId: idField("Wallet"), password },
      secrets: ["password"],
      reveals: true,
    }),
    command({
      name: "close_token_accounts",
      title: "Close empty Solana token accounts",
      about: "Close empty Solana token accounts and get their rent back.",
      route: "POST /api/wallets/:walletId/close-token-accounts",
      consent: "spend",
      input: {
        walletId: idField("Wallet"),
        accounts: z.array(z.string().min(32).max(64)).min(1).max(200).optional().describe("Which ones; every empty one when left out."),
        idempotencyKey: key,
      },
      body: ({ walletId: _, ...a }) => ({ ...a, idempotencyKey: a.idempotencyKey ?? randomUUID() }),
    }),
    command({
      name: "set_primary_wallet",
      title: "Set a network's primary wallet",
      about: "Set a network's primary wallet: where a closed strategy's money returns. Give a wallet or an address.",
      route: "PUT /api/primary-wallets/:chain",
      input: { chain, walletId: idField("Wallet").optional(), address: z.string().min(20).optional().describe("An address of the address book.") },
      body: ({ walletId, address }) => {
        if (Boolean(walletId) === Boolean(address)) throw new ToolError("Give either walletId or address.");
        return walletId ? { walletId } : { address };
      },
    }),
    command({
      name: "clear_primary_wallet",
      title: "Clear a network's primary wallet",
      route: "DELETE /api/primary-wallets/:chain",
      input: { chain },
      done: "Cleared.",
    }),
    command({
      name: "add_address",
      title: "Add an address to the address book",
      route: "POST /api/address-book",
      input: { chain, address: AddressBookCreate.shape.address.describe("The address."), label: z.string().min(1).max(64).describe("Its name."), password },
      secrets: ["password"],
    }),
    command({
      name: "set_address_icon",
      title: "Set a saved address's icon",
      route: "PATCH /api/address-book/:id",
      input: { id: idField("Address book entry"), icon: AddressBookIconUpdate.shape.icon.describe("The icon, or null to remove it.") },
      consent: "none",
    }),
    command({
      name: "delete_address",
      title: "Remove an address from the address book",
      route: "DELETE /api/address-book/:id",
      input: { id: idField("Address book entry") },
      say: (answer) => {
        const { cancelled } = answer as { cancelled?: number };
        return cancelled ? `Removed. Withdrawals to it cancelled before anything was signed: ${cancelled}.` : "Removed.";
      },
    }),
    command({
      name: "approve_transfer",
      title: "Approve a transfer an agent asked for",
      route: "POST /api/transfer-requests/:id/approve",
      input: { id: idField("Transfer request") },
      consent: "spend",
    }),
    command({
      name: "reject_transfer",
      title: "Turn down a transfer an agent asked for",
      route: "POST /api/transfer-requests/:id/reject",
      input: { id: idField("Transfer request") },
      consent: "none",
    }),

    // ---------- trading ----------
    command({
      name: "set_trading_mode",
      title: "Switch between test and real trading",
      about: `Switch between test (paper) and real (live) trading. Live spends real money, needs DIVERSIFY_ALLOW_LIVE=true on the server, an open vault and the phrase "${LIVE_CONFIRM_PHRASE}".`,
      route: "POST /api/settings/trading-mode",
      input: { mode: z.enum(["paper", "live"]).describe("paper: simulated. live: real money."), confirmPhrase: z.string().optional().describe("For live.") },
      levels: ["none", "spend"],
      consent: (a) => (a.mode === "paper" ? "none" : "spend"),
      phrase: (a) => (a.mode === "live" ? LIVE_CONFIRM_PHRASE : null),
      done: "The trading mode is set.",
    }),
    command({
      name: "resume_trading",
      title: "Turn the emergency stop off",
      route: "POST /api/settings/kill-switch",
      consent: "spend",
      body: () => ({ on: false }),
      done: "The emergency stop is off: buying goes on.",
    }),
    command({ name: "release_held_buys", title: "Release every held buy", route: "POST /api/executions/release-all", consent: "spend" }),
    command({ name: "cancel_held_buys", title: "Cancel every held buy", route: "POST /api/executions/cancel-held" }),
    command({
      name: "apply_pricing_policy",
      title: "One stock pricing policy for many strategies",
      route: "POST /api/strategies/pricing-policy",
      input: { ...PricingPolicyApply.shape, dryRun: z.boolean().default(true).describe("true only shows what would change.") },
      levels: ["none", "confirm"],
      consent: (a) => (a.dryRun === false ? "confirm" : "none"),
    }),
    command({
      name: "set_lane_transfers",
      title: "Let a strategy move money between its networks",
      route: "PATCH /api/strategies/:strategyId/lane-transfers",
      input: { strategyId: idField("Strategy"), on: z.boolean().describe("On or off.") },
      levels: ["none", "spend"],
      consent: (a) => (a.on === false ? "none" : "spend"),
      done: "Saved.",
    }),
    command({
      name: "update_cross_chain",
      title: "Moving money between networks: switch and limits",
      route: "PATCH /api/settings/cross-chain",
      input: CrossChainSettingsPatch.shape,
      levels: ["none", "spend"],
      consent: (a) => (a.enabled === false && Object.keys(a).length === 1 ? "none" : "spend"),
      done: "Saved.",
    }),
    command({
      name: "set_rent_reclaim",
      title: "Reclaim Solana account deposits automatically: on or off",
      about: "Let the engine close the wallets' empty Solana token accounts by itself; their rent returns to the same wallet. Off by default.",
      route: "PATCH /api/settings/reclaim-rent",
      input: { enabled: z.boolean().describe("On or off.") },
      levels: ["none", "spend"],
      consent: (a) => (a.enabled === false ? "none" : "spend"),
      done: "Saved.",
    }),
    command({
      name: "set_history_on_remove",
      title: "History of what you remove: keep or erase",
      about: "Whether the purchases of a wallet, strategy or basket stay in the statistics when you remove it (keep, the default) or are erased for good.",
      route: "PATCH /api/settings/history",
      input: HistorySettings.shape,
      levels: ["none", "confirm"],
      consent: (a) => (a.onRemove === "erase" ? "confirm" : "none"),
      done: "Saved.",
    }),
    command({
      name: "create_bridge",
      title: "Plan a transfer of USDC to another network",
      about: "Plan a transfer of USDC between two of your wallets on different networks. Nothing moves until approve-bridge.",
      route: "POST /api/crosschain/bridges",
      input: { ...BridgeOpCreate.shape, ...amountFields },
      consent: "none",
      adds: true,
      body: ({ amount, amountBaseUnits, ...a }) => ({ ...a, amount: toBaseUnits({ amount, amountBaseUnits }, USDC, "USDC") }),
    }),
    command({
      name: "approve_bridge",
      title: "Approve a transfer between networks",
      about: "Approve a transfer between networks, exactly as planned: the plan's hash is in get-lane-transfer or create-bridge.",
      route: "POST /api/crosschain/bridges/:id/approve",
      input: { id: idField("Transfer"), planHash: z.string().min(16).max(128).describe("The hash of the plan you saw.") },
      consent: "spend",
      body: ({ planHash }) => ({ planHash, confirm: true }),
    }),
    command({
      name: "cancel_bridge",
      title: "Cancel a transfer between networks",
      route: "POST /api/crosschain/bridges/:id/cancel",
      input: { id: idField("Transfer") },
    }),
    command({
      name: "resume_bridge",
      title: "Continue a stopped transfer",
      route: "POST /api/crosschain/bridges/:id/resume",
      input: { id: idField("Transfer") },
      consent: "spend",
    }),
    command({
      name: "requote_bridge",
      title: "Buy again after a transfer, or keep the USDC",
      route: "POST /api/crosschain/bridges/:id/requote",
      input: { id: idField("Transfer"), ...BridgeOpRequote.omit({ confirm: true }).shape },
      consent: "spend",
      body: ({ id: _, ...a }) => ({ ...a, confirm: true }),
    }),
    command({
      name: "resolve_bridge",
      title: "Say how a stuck transfer ended",
      about: "Say how a stuck transfer ended, after checking it on an explorer. The books follow what you say.",
      route: "POST /api/crosschain/bridges/:id/resolve",
      input: { id: idField("Transfer"), ...BridgeOpResolve.omit({ confirm: true }).shape, ...amountFields },
      consent: "spend",
      body: ({ id: _, amount, amountBaseUnits, ...a }) => ({
        ...a,
        ...((amount ?? amountBaseUnits) !== undefined && { amount: toBaseUnits({ amount, amountBaseUnits }, USDC, "USDC") }),
        confirm: true,
      }),
    }),
    command({
      name: "repair_books",
      title: "Repair the books as the dry run planned",
      about: "Repair the books: give strategies back what failed buys kept. Read get-reconciliation first.",
      route: "POST /api/diagnostics/reconciliation/repair",
      input: RepairRequest.shape,
      consent: "spend",
    }),
    command({
      name: "dismiss_scan_gap",
      title: "Stop reporting an unread range of blocks",
      route: "POST /api/diagnostics/scan-gaps/:id/dismiss",
      input: { id: idField("Scan gap") },
      done: "Dismissed.",
    }),

    // ---------- access ----------
    ...keyCommands(),
    command({ name: "list_sign_in_wallets", title: "Wallets that can sign in", route: "GET /api/auth/admins" }),
    command({
      name: "request_sign_in_wallet",
      title: "Add a sign-in wallet: the text to sign",
      about: "Add a sign-in wallet, step 1: the text that wallet signs. Step 2 is add-sign-in-wallet. The panel does both at once.",
      route: "POST /api/auth/link/challenge",
      input: { kind: z.enum(["evm", "solana"]).describe("Its network."), address: addressField.describe("Its address."), password: passwordIfAsked },
      secrets: ["password"],
      consent: "none",
      // Its line breaks are part of what is signed.
      say: (answer) => (answer as { message: string }).message.replace(/[^\P{C}\n]/gu, ""),
    }),
    command({
      name: "add_sign_in_wallet",
      title: "Add a sign-in wallet: its signature",
      route: "POST /api/auth/link/verify",
      files: ["message"],
      input: {
        kind: z.enum(["evm", "solana"]).describe("Its network."),
        address: addressField.describe("Its address."),
        message: z.string().describe("The text from step 1, unchanged and with its line breaks: --message @file."),
        signature: z.string().describe("The wallet's signature of it."),
      },
    }),
    command({
      name: "remove_sign_in_wallet",
      title: "Remove a sign-in wallet",
      route: "DELETE /api/auth/admins/:kind/:address",
      input: { kind: z.enum(["evm", "solana"]).describe("Its network."), address: addressField.describe("Its address."), password: passwordIfAsked },
      secrets: ["password"],
    }),
    command({ name: "list_sessions", title: "Signed-in browsers and terminals", route: "GET /api/auth/sessions" }),
    command({
      name: "end_session",
      title: "Sign out a browser or terminal",
      route: "DELETE /api/auth/sessions/:id",
      input: { id: idField("Session"), password: passwordIfAsked },
      secrets: ["password"],
    }),
    command({
      name: "end_other_sessions",
      title: "Sign out everywhere but here",
      route: "DELETE /api/auth/sessions",
      input: { password: passwordIfAsked },
      secrets: ["password"],
    }),

    // ---------- connections ----------
    ...telegramCommands(),
    command({ name: "list_providers", title: "Services and their keys (masked)", route: "GET /api/providers" }),
    command({
      name: "set_provider_key",
      title: "Set a service's key",
      route: "PUT /api/providers",
      input: { id: idField("Service"), value: secret("The service's key.") },
      secrets: ["value"],
      body: ({ id, value }) => ({ keys: { [id]: value ?? "(hidden)" } }),
      done: "Saved.",
    }),
    command({
      name: "remove_provider_key",
      title: "Remove a service's key",
      route: "PUT /api/providers",
      input: { id: idField("Service") },
      body: ({ id }) => ({ keys: { [id]: null } }),
      done: "Removed.",
    }),
    command({
      name: "test_provider",
      title: "Test a service",
      route: "POST /api/providers/test",
      input: { id: idField("Service"), value: secret("A key to test before saving it.").optional() },
      secrets: ["value"],
      consent: "none",
    }),
    command({
      name: "update_sources",
      title: "RPC nodes, explorers and checkers",
      route: "PATCH /api/settings/sources",
      about:
        "RPC nodes, explorers and checkers. A network you leave out keeps what it has; an empty list takes it back to the default. An address with a key goes in from a file: --rpc @file.",
      input: SourcesPatch.shape,
      // The engine replaces each part whole, so what is not named here is sent back as it was.
      body: async (a, ctx) => {
        const { sources } = await ctx.api.get("/api/settings", z.object({ sources: Sources }));
        return {
          ...a,
          ...(a.rpc && { rpc: { ...sources.rpc, ...a.rpc } }),
          ...(a.explorers && { explorers: { ...sources.explorers, ...a.explorers } }),
        };
      },
      done: "Saved.",
    }),
    command({
      name: "test_rpc",
      title: "Test an RPC node",
      route: "POST /api/settings/sources/rpc-test",
      input: { chain: RpcTestRequest.shape.chain, url: RpcTestRequest.shape.url.describe("The node's address; it may hold a key.") },
      secrets: ["url"],
      consent: "none",
    }),

    // ---------- assets ----------
    command({ name: "get_watchlist", title: "Watched tokens", route: "GET /api/watchlist" }),
    command({
      name: "watch_token",
      title: "Watch a token",
      route: "POST /api/watchlist",
      input: { chain, address: addressField },
      consent: "none",
      body: ({ chain: c, address }) => ({ tokens: [{ chain: c, address }] }),
    }),
    command({
      name: "unwatch_token",
      title: "Stop watching a token",
      route: "DELETE /api/watchlist/:chain/:address",
      input: { chain, address: addressField },
      consent: "none",
    }),
    command({
      name: "tag_token",
      title: "Set a token's tags",
      route: "PATCH /api/tokens/:chain/:address",
      input: { chain, address: addressField, tags: TokenPatch.shape.tags.describe("Its tags."), favorite: z.boolean().optional().describe("Favorite or not.") },
      consent: "none",
    }),
    command({
      name: "sync_tokens",
      title: "Read the token lists again",
      route: "POST /api/tokens/sync",
      input: { chain: chain.optional() },
      consent: "none",
    }),

    // ---------- non-custodial vaults ----------
    command({ name: "get_vault_contract", title: "A non-custodial vault's state", route: "GET /api/vaults/:walletId", input: { walletId: idField("Wallet") } }),
    command({
      name: "prepare_vault_contract",
      title: "Prepare a non-custodial vault",
      about: "Prepare a non-custodial vault: the answer is a transaction for your own wallet to sign.",
      route: "POST /api/vaults/prepare",
      input: VaultPrepare.shape,
    }),
    command({
      name: "vault_contract_transaction",
      title: "A vault transaction for you to sign",
      about: "A vault transaction for your own wallet to sign: policy, pause, revoke, withdraw all.",
      route: "POST /api/vaults/:walletId/owner-tx",
      input: { walletId: idField("Wallet"), action: VaultOwnerAction.describe('E.g. {"action":"pause"}.') },
      consent: "none",
      body: ({ action }) => action,
    }),
  ];
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** Any route of the engine, for what has no command of its own (like `gh api`). The server decides what this sign-in may do. */
export function apiCommand(): Command {
  const input = {
    method: z.enum(METHODS).default("GET").describe("HTTP method."),
    path: z
      .string()
      .regex(/^\/api\/[\w\-./:%?=&,+~]*$/, "An address of the engine, e.g. /api/overview")
      .describe("Address, with its query: /api/events?limit=5"),
    body: z.unknown().optional().describe("JSON body. Secrets go in from a file or stdin: --body @file, --body -."),
  };
  const build = (a: Record<string, unknown>): Request => {
    const url = new URL(String(a.path), "http://engine");
    // "/api/../x" would leave the API; the address asked for is the one that is sent.
    if (!url.pathname.startsWith("/api/")) throw new ToolError("The address must stay under /api/.");
    return {
      method: (a.method ?? "GET") as Method,
      path: url.pathname,
      ...(url.search && { query: Object.fromEntries(url.searchParams) }),
      ...(a.body !== undefined && { body: a.body }),
    };
  };
  const tool = defineTool({
    name: "api",
    title: "Any request to the engine's API",
    description: "Any request to the engine's API: diversify api GET /api/overview. A GET runs at once; anything else asks first.",
    inputSchema: input,
    forPeople: true,
    annotations: SPENDS,
    scope: "read",
    async run(args, ctx) {
      const r = build(args);
      const query = r.query && Object.keys(r.query).length ? `?${new URLSearchParams(r.query)}` : "";
      const answer = await send(ctx.api, r.method === "GET" ? r : { ...r, path: r.path + query, query: undefined });
      return { text: jsonText(answer, 2), data: Array.isArray(answer) ? { items: answer } : ((answer ?? {}) as Record<string, unknown>) };
    },
  });
  return {
    ...tool,
    owner: {
      ownerOnly: false,
      levels: ["none", "spend"],
      consent: (a) => ((a.method ?? "GET") === "GET" ? "none" : "spend"),
      secrets: [],
      needs: () => [],
      twice: [],
      files: [],
      adds: true,
      reveals: false,
      warning: null,
      phrase: null,
      preview: async (a) => build(a),
    },
  };
}
