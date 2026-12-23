import {
  CHAINS,
  CloseTokenAccounts,
  CloseTokenAccountsResult,
  formatUnits,
  NATIVE,
  TOKEN_ACCOUNT_BLOCK_TEXT,
  TokenAccounts,
  type CloseSummary,
  type TokenAccountView,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import type { TokenAccountInfo } from "../chains/types.ts";
import { publicExecution, type ExecutionRow, type WalletRow } from "../db/store.ts";
import { DEFAULT_FEE_LEVEL } from "../engine/executor.ts";
import { assessTokenAccounts, supportsClosingAccounts, type TokenAccountDriver } from "../engine/token-accounts.ts";
import { assertSameMode } from "./funding.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";

const IdParam = z.object({ id: z.string() });
const KIND = "close_accounts";

export function registerTokenAccountRoutes(r: ZodApi, app: App): void {
  const wallet = (id: string): WalletRow => {
    const w = app.store.getWallet(id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    return w;
  };
  const driverOf = (w: WalletRow): TokenAccountDriver => {
    if (!app.chains.enabled(w.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[w.chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
    const d = app.chains.get(w.chain);
    if (!supportsClosingAccounts(d)) throw new HttpError(400, "unsupported_chain", `${CHAINS[w.chain].name} has no token accounts to close`);
    return d;
  };

  /** What closing accounts (`counts`: how many per transaction) returns and costs, in the coin, in USD, and as the network fee. */
  const summarize = async (w: WalletRow, d: TokenAccountDriver, counts: number[], rent: bigint): Promise<CloseSummary> => {
    const digits = CHAINS[w.chain].nativeDecimals;
    const fees = await Promise.all(counts.map((n) => d.estimateCloseAccountsFee(n, DEFAULT_FEE_LEVEL))).catch(() => null);
    const fee = fees === null ? null : fees.reduce((sum, f) => sum + f, 0n);
    const usd = async (amount: bigint) => (amount === 0n ? 0 : await app.prices.valueUsd(w.chain, NATIVE, amount).catch(() => null));
    return {
      accounts: counts.reduce((a, b) => a + b, 0),
      transactions: counts.length,
      rentLamports: rent.toString(),
      rentSol: formatUnits(rent, digits, digits),
      rentUsd: await usd(rent),
      feeLamports: fee?.toString() ?? null,
      feeUsd: fee === null ? null : await usd(fee),
    };
  };
  const chunkSizes = (n: number, per: number): number[] => Array.from({ length: Math.ceil(n / per) }, (_, i) => Math.min(per, n - i * per));
  const rentOf = (infos: readonly TokenAccountInfo[]): bigint => infos.reduce((sum, a) => sum + a.rentLamports, 0n);

  // The list is read-only and shows nothing a balance read doesn't: any API key may read it. Closing is owner-only (http.ts OWNER_ONLY).
  r.get("/api/wallets/:id/token-accounts", { schema: { params: IdParam, response: { 200: TokenAccounts } } }, async (req) => {
    const w = wallet(req.params.id);
    const d = driverOf(w);
    let listed: TokenAccountInfo[];
    try {
      listed = await d.listTokenAccounts(w.address);
    } catch (err) {
      throw new HttpError(502, "rpc_error", `Can't read the token accounts: ${errorMessage(err)}`);
    }
    const assessed = assessTokenAccounts(app.store, w, listed);
    const digits = CHAINS[w.chain].nativeDecimals;
    const coinUsd = await app.prices.valueUsd(w.chain, NATIVE, 10n ** BigInt(digits)).catch(() => null);
    const accounts: TokenAccountView[] = assessed.map((a) => {
      const token = app.store.getToken(w.chain, a.info.mint);
      return {
        account: a.info.account,
        mint: a.info.mint,
        symbol: token?.symbol ?? null,
        decimals: token?.decimals ?? null,
        program: a.info.program,
        amount: a.info.amount.toString(),
        isNative: a.info.isNative,
        rentLamports: a.info.rentLamports.toString(),
        rentUsd: coinUsd === null ? null : (Number(a.info.rentLamports) / 10 ** digits) * coinUsd,
        closable: a.closable,
        reason: a.reason,
        note: a.note,
      };
    });
    // The ones that can be closed come first.
    accounts.sort((a, b) => Number(b.closable) - Number(a.closable));
    const closable = assessed.filter((a) => a.closable).map((a) => a.info);
    const fee = await d.estimateCloseAccountsFee(d.closeAccountsPerTx, DEFAULT_FEE_LEVEL).catch(() => null);
    return {
      walletId: w.id,
      chain: w.chain,
      accounts,
      perTransaction: d.closeAccountsPerTx,
      feePerTransaction: fee?.toString() ?? null,
      feePerTransactionUsd: fee === null ? null : await app.prices.valueUsd(w.chain, NATIVE, fee).catch(() => null),
      summary: await summarize(w, d, chunkSizes(closable.length, d.closeAccountsPerTx), rentOf(closable)),
    };
  });

  r.post(
    "/api/wallets/:id/close-token-accounts",
    { schema: { params: IdParam, body: CloseTokenAccounts, response: { 200: CloseTokenAccountsResult } } },
    async (req) => {
      requireOwner(req, "closing token accounts");
      const w = wallet(req.params.id);
      const d = driverOf(w);
      const { idempotencyKey } = req.body;
      const mode = app.store.getSettings().tradingMode;

      // A key seen before for this wallet returns what it queued, whatever has happened to the accounts since.
      const replay = (): ExecutionRow[] => {
        const earlier = app.store.executionsByIdempotencyKey(w.id, KIND, idempotencyKey);
        if (earlier.length === 0) return [];
        const queued = new Set(earlier.flatMap((e) => (Array.isArray(e.params.accounts) ? (e.params.accounts as string[]) : [])));
        const asked = req.body.accounts;
        if (asked && (asked.length !== queued.size || asked.some((a) => !queued.has(a)))) {
          throw new HttpError(409, "idempotency_conflict", "This idempotency key was used for a different set of accounts");
        }
        return earlier;
      };
      const respond = async (executions: ExecutionRow[]) => {
        const sizes = executions.map((e) => (e.params.accounts as string[]).length);
        const rent = executions.reduce((sum, e) => sum + BigInt(e.amountIn), 0n);
        return { executions: executions.map(publicExecution), summary: await summarize(w, d, sizes, rent) };
      };
      const earlier = replay();
      if (earlier.length > 0) return respond(earlier);

      if (!w.secret) throw new HttpError(400, "watch_only", "This is a watch-only wallet: it has no key to sign with");
      if (!w.enabled) throw new HttpError(409, "wallet_disabled", "The wallet is disabled");
      let listed: TokenAccountInfo[];
      try {
        listed = await d.listTokenAccounts(w.address);
      } catch (err) {
        throw new HttpError(502, "rpc_error", `Can't read the token accounts: ${errorMessage(err)}`);
      }
      // Only what the wallet owns can be named: an address that isn't in its own list is refused, never passed on.
      const assessed = new Map(assessTokenAccounts(app.store, w, listed).map((a) => [a.info.account, a]));
      const chosen = req.body.accounts ? [...new Set(req.body.accounts)] : [...assessed.values()].filter((a) => a.closable).map((a) => a.info.account);
      if (chosen.length === 0) throw new HttpError(409, "nothing_to_close", "No token account of this wallet can be closed right now");
      const infos: TokenAccountInfo[] = [];
      for (const account of chosen) {
        const a = assessed.get(account);
        if (!a) throw new HttpError(400, "unknown_account", `${account} is not a token account of this wallet`);
        if (!a.closable)
          throw new HttpError(409, "not_closable", `${account} can't be closed: ${TOKEN_ACCOUNT_BLOCK_TEXT[a.reason]}${a.note ? ` (${a.note})` : ""}`);
        infos.push(a.info);
      }

      // Another request with the same key may have landed while the chain was read: look again and insert in one step.
      const created = app.store.transaction((): ExecutionRow[] => {
        const raced = replay();
        if (raced.length > 0) return raced;
        assertSameMode(app, mode);
        const sizes = chunkSizes(infos.length, d.closeAccountsPerTx);
        return sizes.map((size, i) => {
          // Every transaction but the last is full, so a part starts where the previous full ones ended.
          const part = infos.slice(i * d.closeAccountsPerTx, i * d.closeAccountsPerTx + size);
          const e = app.store.insertExecution({
            kind: KIND,
            mode,
            status: "pending",
            chain: w.chain,
            walletId: w.id,
            depositId: null,
            strategyId: null,
            parentId: null,
            assetIn: NATIVE,
            assetOut: null,
            amountIn: rentOf(part).toString(),
            toAddress: null,
            params: { accounts: part.map((a) => a.account), runMode: mode, idempotencyKey, part: i + 1, parts: sizes.length },
          });
          if (!e) throw new Error("The close execution was not stored");
          return e;
        });
      });
      app.bus.log("warn", KIND, `Closing ${infos.length} token account${infos.length === 1 ? "" : "s"} on ${w.label}; the rent returns to the wallet`, {
        executionId: created[0]?.id,
      });
      void app.executor.tick();
      return respond(created);
    },
  );
}
