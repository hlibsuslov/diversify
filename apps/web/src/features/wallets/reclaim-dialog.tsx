import { useRef, useState } from "react";
import {
  CHAINS,
  formatUnits,
  TERMINAL_STATUSES,
  type CloseTokenAccountsResult,
  type Execution,
  type TokenAccountBlock,
  type TokenAccountView,
  type Wallet,
} from "@diversify/shared";
import { Address } from "@/components/common/address";
import { Modal } from "@/components/common/modal";
import { ErrorState } from "@/components/common/states";
import { ExecutionStatusBadge } from "@/components/common/status-badges";
import { TokenIcon } from "@/components/common/token-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { useSettings } from "@/hooks/use-settings";
import { useCloseTokenAccounts, useTokenAccounts, useTrackedExecutions } from "@/hooks/use-wallets";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { closableAccounts, summarizeSelection } from "./reclaim";

interface Props {
  wallet: Wallet | null;
  onClose: () => void;
}

/**
 * Reclaims the rent deposit of a Solana wallet's empty token accounts. The server says which accounts can be closed and why the
 * others stay; the owner picks, sees what comes back and what it costs, and confirms. The deposit goes to this wallet only: the
 * request carries no address.
 */
export function ReclaimDialog({ wallet, onClose }: Props) {
  return wallet ? <ReclaimModal key={wallet.id} wallet={wallet} onClose={onClose} /> : null;
}

const sol = (lamports: bigint | string, chain: Wallet["chain"]) => {
  const { nativeDecimals } = CHAINS[chain];
  return formatUnits(lamports, nativeDecimals, nativeDecimals);
};

function ReclaimModal({ wallet, onClose }: { wallet: Wallet; onClose: () => void }) {
  const t = useT();
  const accounts = useTokenAccounts(wallet.id);
  const settings = useSettings();
  const close = useCloseTokenAccounts();
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const [queued, setQueued] = useState<CloseTokenAccountsResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One key per selection: a repeated click, or a retry after a lost answer, returns what was queued instead of queueing it again.
  const key = useRef(crypto.randomUUID());
  const coin = CHAINS[wallet.chain].nativeSymbol;

  const data = accounts.data;
  const closable = data ? closableAccounts(data) : [];
  const current = picked ?? new Set(closable.map((a) => a.account));
  const sel = data ? summarizeSelection(data, current) : null;

  function pick(next: Set<string>) {
    setPicked(next);
    setError(null);
    key.current = crypto.randomUUID();
  }
  function toggle(account: string, on: boolean) {
    const next = new Set(current);
    if (on) next.add(account);
    else next.delete(account);
    pick(next);
  }

  async function submit() {
    setError(null);
    try {
      setQueued(await close.mutateAsync({ walletId: wallet.id, accounts: [...current], idempotencyKey: key.current }));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("wallets.reclaim.failed"));
    }
  }

  const live = settings.data?.tradingMode === "live";
  const footer = queued ? (
    <Button onClick={onClose}>{t("common.done")}</Button>
  ) : (
    <>
      <Button variant="outline" onClick={onClose}>
        {t("common.cancel")}
      </Button>
      <Button onClick={() => void submit()} disabled={!sel || sel.count === 0 || close.isPending}>
        {close.isPending && <Spinner data-icon="inline-start" />}
        {sel && sel.count > 0 ? t("wallets.reclaim.submit", { amount: sol(sel.rent, wallet.chain), symbol: coin }) : t("wallets.reclaim.menu")}
      </Button>
    </>
  );

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={queued ? t("wallets.reclaim.queuedTitle") : t("wallets.reclaim.title", { label: wallet.label })}
      description={t("wallets.reclaim.desc")}
      footer={footer}
    >
      {queued ? (
        <ReclaimProgress wallet={wallet} result={queued} />
      ) : accounts.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("wallets.reclaim.loading")}>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-4/5" />
        </div>
      ) : accounts.isError ? (
        <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} title={t("wallets.reclaim.unavailable")} />
      ) : (
        data &&
        sel && (
          <div className="flex flex-col gap-5">
            {closable.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("wallets.reclaim.none")}</p>
            ) : (
              <section aria-labelledby="reclaim-empty" className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-3">
                  <h3 id="reclaim-empty" className="text-sm font-medium">
                    {t("wallets.reclaim.emptyAccounts")}
                  </h3>
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Checkbox
                      id="reclaim-all"
                      checked={sel.count === closable.length ? true : sel.count === 0 ? false : "indeterminate"}
                      onCheckedChange={(v) => pick(v === true ? new Set(closable.map((a) => a.account)) : new Set())}
                    />
                    <label htmlFor="reclaim-all" className="cursor-pointer">
                      {t("wallets.reclaim.selectAll")}
                    </label>
                  </div>
                </div>
                <ul className="flex flex-col divide-y rounded-xl border px-3">
                  {closable.map((a) => (
                    <AccountRow key={a.account} wallet={wallet} a={a} checked={current.has(a.account)} onChange={(on) => toggle(a.account, on)} />
                  ))}
                </ul>
              </section>
            )}

            {closable.length > 0 && <Totals wallet={wallet} selection={sel} total={closable.length} />}
            {closable.length > 0 && <p className="text-sm text-muted-foreground">{live ? t("wallets.reclaim.live") : t("wallets.reclaim.paper")}</p>}
            {error && <FieldError role="alert">{error}</FieldError>}
            <KeptAccounts wallet={wallet} kept={data.accounts.filter((a) => !a.closable)} />
          </div>
        )
      )}
    </Modal>
  );
}

function symbolOf(a: TokenAccountView, unknown: string): string {
  return a.symbol ?? unknown;
}

function AccountRow({ wallet, a, checked, onChange }: { wallet: Wallet; a: TokenAccountView; checked: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  const symbol = symbolOf(a, t("wallets.reclaim.unknownToken"));
  return (
    <li className="flex items-center gap-3 py-2">
      <Checkbox
        id={`reclaim-${a.account}`}
        checked={checked}
        onCheckedChange={(v) => onChange(v === true)}
        aria-label={t("wallets.reclaim.accountAria", { symbol, address: shortMiddle(a.account, 6, 4) })}
      />
      <label htmlFor={`reclaim-${a.account}`} className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <TokenIcon chain={wallet.chain} asset={a.mint} symbol={a.symbol ?? "?"} size="sm" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium">{symbol}</span>
          <span className="font-mono text-xs text-muted-foreground">{shortMiddle(a.account, 6, 4)}</span>
          {a.program === "token-2022" && <Badge variant="neutral">{t("wallets.reclaim.token2022")}</Badge>}
        </span>
        <span className="shrink-0 text-sm tabular-nums">
          {sol(a.rentLamports, wallet.chain)} {CHAINS[wallet.chain].nativeSymbol}
        </span>
      </label>
    </li>
  );
}

function Totals({ wallet, selection, total }: { wallet: Wallet; selection: ReturnType<typeof summarizeSelection>; total: number }) {
  const t = useT();
  const coin = CHAINS[wallet.chain].nativeSymbol;
  return (
    <dl
      className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 rounded-xl bg-muted/50 p-3 text-sm"
      aria-label={t("wallets.reclaim.selected", { count: selection.count, total })}
    >
      <dt className="text-muted-foreground">{t("wallets.reclaim.selected", { count: selection.count, total })}</dt>
      <dd className="text-right text-muted-foreground tabular-nums">{t.plural("wallets.reclaim.transactions", selection.transactions)}</dd>
      <dt className="font-medium">{t("wallets.reclaim.rent")}</dt>
      <dd className="text-right font-medium tabular-nums">
        {sol(selection.rent, wallet.chain)} {coin} <span className="font-normal text-muted-foreground">{formatUsd(selection.rentUsd)}</span>
      </dd>
      <dt className="text-muted-foreground">{t("wallets.reclaim.fee")}</dt>
      <dd className="text-right text-muted-foreground tabular-nums">
        {selection.fee === null ? "—" : t("wallets.reclaim.feeValue", { fee: sol(selection.fee, wallet.chain), symbol: coin })}{" "}
        {selection.feeUsd !== null && selection.feeUsd >= 0.01 && <span>{formatUsd(selection.feeUsd)}</span>}
      </dd>
    </dl>
  );
}

const REASON: Record<TokenAccountBlock, MessageKey> = {
  balance: "wallets.reclaim.reason.balance",
  withheld_fees: "wallets.reclaim.reason.withheld_fees",
  close_authority: "wallets.reclaim.reason.close_authority",
  extension: "wallets.reclaim.reason.extension",
  strategy: "wallets.reclaim.reason.strategy",
  execution: "wallets.reclaim.reason.execution",
};

/** Why an account stays: the reason in words, with the strategy's name when that is the reason. */
function reasonText(a: TokenAccountView, t: ReturnType<typeof useT>): string {
  if (a.reason === null) return "";
  if (a.reason === "strategy" && a.note) return t("wallets.reclaim.reason.strategyNamed", { name: a.note });
  return t(REASON[a.reason]);
}

function KeptAccounts({ wallet, kept }: { wallet: Wallet; kept: TokenAccountView[] }) {
  const t = useT();
  if (kept.length === 0) return null;
  return (
    <details className="group rounded-xl border px-3 py-2 text-sm">
      <summary className="cursor-pointer select-none font-medium">{t("wallets.reclaim.kept", { count: kept.length })}</summary>
      <p className="mt-1 text-xs text-muted-foreground">{t("wallets.reclaim.keptDesc")}</p>
      <ul className="mt-2 flex flex-col divide-y">
        {kept.map((a) => (
          <li key={a.account} className="flex items-center gap-3 py-2">
            <TokenIcon chain={wallet.chain} asset={a.mint} symbol={a.symbol ?? "?"} size="sm" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span className="font-medium">{symbolOf(a, t("wallets.reclaim.unknownToken"))}</span>
                <span className="font-mono text-xs text-muted-foreground">{shortMiddle(a.account, 6, 4)}</span>
              </span>
              <span className="text-xs text-muted-foreground">{reasonText(a, t)}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** One line per transaction: queued, sent, confirmed or why not; once all are confirmed, what came back. */
function ReclaimProgress({ wallet, result }: { wallet: Wallet; result: CloseTokenAccountsResult }) {
  const t = useT();
  const tracked = useTrackedExecutions(
    wallet.id,
    "close_accounts",
    result.executions.map((e) => e.id),
  );
  const current: Execution[] = result.executions.map((e) => tracked.data?.find((x) => x.id === e.id) ?? e);
  const settled = current.every((e) => TERMINAL_STATUSES.includes(e.status));
  const confirmed = current.filter((e) => e.status === "confirmed");
  const returned = confirmed.reduce((sum, e) => sum + BigInt(e.actualOut ?? e.amountIn), 0n);
  const coin = CHAINS[wallet.chain].nativeSymbol;
  const paper = current.every((e) => e.mode === "paper");
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y" aria-label={t("wallets.reclaim.progress")}>
        {current.map((e, i) => (
          <li key={e.id} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-sm font-medium">{t("wallets.reclaim.part", { index: i + 1, total: current.length })}</span>
              {e.txHash && <Address value={e.txHash} chain={e.chain} kind="tx" />}
              <ExecutionStatusBadge status={e.status} />
            </div>
            {(e.status === "failed" || e.status === "skipped") && e.error && (
              <p className="text-sm text-danger [overflow-wrap:anywhere]">{t("wallets.reclaim.failedBecause", { reason: serverText(e.error) })}</p>
            )}
          </li>
        ))}
      </ul>
      {settled && confirmed.length > 0 && (
        <p className="text-sm font-medium" aria-live="polite">
          {paper ? t("wallets.reclaim.paperDone") : t("wallets.reclaim.done", { amount: sol(returned, wallet.chain), symbol: coin })}
        </p>
      )}
    </div>
  );
}
