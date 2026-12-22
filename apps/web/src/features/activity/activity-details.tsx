import type { ReactNode } from "react";
import { Notice } from "@/components/common/notice";
import { ArrowDownIcon, ArrowRightIcon, ArrowUpRightIcon, ExternalLinkIcon, PlayIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { errorCodeOf, explorerUrl, type ActivityTrace, type BatchSummary, type ChainKey, type Execution } from "@diversify/shared";
import { ErrorNotice } from "@/features/help/error-notice";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Address } from "@/components/common/address";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { useActivityTrace } from "@/hooks/use-activity";
import { chainName } from "@/lib/chains";
import { formatDateTime, formatUsd, shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { traceTransactions, type Lookups, type Party, type TxRef } from "./activity-model";
import { useSingleLine, type Single } from "./activity-row";
import { DepositSplitView } from "./deposit-split";
import { availableActions, type RowAction } from "./execution-actions";
import { healthLook, PartyMark, PartyName, StatusTag, useSymbol } from "./feed-parts";
import { ended, TraceSteps } from "./trace-panel";

type OnAction = (ex: Execution, action: RowAction) => void;

/*
 * One entry in full, opened in place under its row (the row already names it): the exact amount with its status and time,
 * from and to with their marks, network and fee, the steps the money took, the transactions folded away, then the
 * entry's own actions. Flat on the fold's surface: no boxes inside it.
 */

/** The exact amount first (a batch's total is on its row already), then its dollar value, status and time on one muted line. */
export function Summary({ amount, usd, status, at }: { amount?: ReactNode; usd: string | null; status: ReactNode; at: string }) {
  return (
    <div className="flex flex-col gap-1">
      {amount && <p className="text-base leading-tight font-semibold tabular-nums">{amount}</p>}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        {usd && <span className="tabular-nums">{usd}</span>}
        {status}
        <time dateTime={at} className="tabular-nums">
          {formatDateTime(at)}
        </time>
      </p>
    </div>
  );
}

/** From and To, each with its mark, its name and the full address behind a copy and an explorer link: side by side when there is room. */
function Route({ from, to, chain }: { from: Party | null; to: Party | null; chain: ChainKey }) {
  const t = useT();
  if (!from && !to) return null;
  return (
    <div className="flex flex-col gap-1 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center sm:gap-3">
      {from ? <PartyLine label={t("activity.details.from")} party={from} chain={chain} /> : <span className="max-sm:hidden" />}
      {from && to ? (
        <span className="flex w-8 justify-center text-muted-foreground" aria-hidden="true">
          <ArrowDownIcon className="size-3.5 sm:hidden" />
          <ArrowRightIcon className="size-3.5 max-sm:hidden" />
        </span>
      ) : (
        <span className="max-sm:hidden" />
      )}
      {to && <PartyLine label={t("activity.details.to")} party={to} chain={chain} />}
    </div>
  );
}

function PartyLine({ label, party, chain }: { label: string; party: Party; chain: ChainKey }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <PartyMark party={party} fallback={ArrowUpRightIcon} size="md" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-xs text-muted-foreground">{label}</span>
        {party.kind === "unknown" ? (
          <Address value={party.address} chain={chain} kind="address" head={8} tail={6} className="-my-1" />
        ) : (
          <>
            <PartyName party={party} className="font-medium" />
            <Address value={party.address} chain={chain} kind="address" head={6} tail={4} className="-my-1 text-muted-foreground" />
          </>
        )}
      </div>
    </div>
  );
}

/** A short list of facts: label, then value. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 truncate tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

/** A failure in plain words: its kind's icon, title and cause; the original text and the code wait in its details. */
export function ErrorLine({ text, tone, code, over = false }: { text: string; tone: "danger" | "muted"; code?: string | null; over?: boolean }) {
  return <ErrorNotice code={code} details={[text]} variant="block" tone={tone === "muted" ? "muted" : "auto"} over={over} />;
}

const TX_LABEL: Record<TxRef["kind"], MessageKey> = {
  deposit: "activity.details.txDeposit",
  buy: "activity.details.txBuy",
  gas: "activity.details.txGas",
  transfer: "activity.details.txTransfer",
};

function TxLine({ tx }: { tx: TxRef }) {
  const t = useT();
  const symbol = useSymbol(tx.chain, tx.asset);
  const label = t(TX_LABEL[tx.kind], { symbol: symbol ?? "" });
  const hash = (
    <span className="font-mono text-xs" title={tx.hash}>
      {shortMiddle(tx.hash, 8, 6)}
    </span>
  );
  return (
    <li className="flex min-h-7 items-center justify-between gap-2">
      <span className="min-w-0 wrap-anywhere text-muted-foreground">{label}</span>
      {tx.chain === "mock" ? (
        hash
      ) : (
        <a
          href={explorerUrl(tx.chain, "tx", tx.hash)}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`${t("explorer.openTx")} · ${label} · ${tx.hash}`}
          className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-sm hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {hash}
          <ExternalLinkIcon className="size-3" aria-hidden="true" />
        </a>
      )}
    </li>
  );
}

/** Hashes behind the entry, folded: they are for checking on an explorer, not for reading. */
function Technical({ txs }: { txs: TxRef[] }) {
  const t = useT();
  if (txs.length === 0) return null;
  return (
    <ExpandableDetails
      summary={t("activity.details.technical")}
      aside={<span className="text-xs tabular-nums">{txs.length}</span>}
      className="border-t border-foreground/10 pt-2"
    >
      <ul className="flex max-h-56 flex-col divide-y divide-border/60 overflow-y-auto overscroll-contain pr-1 text-xs [&>li]:shrink-0">
        {txs.map((tx) => (
          <TxLine key={tx.key} tx={tx} />
        ))}
      </ul>
    </ExpandableDetails>
  );
}

/** The steps of the batch an entry belongs to, loaded when the entry opens. */
function Steps({ id, lookups, onAction, children }: { id: string; lookups: Lookups; onAction: OnAction; children?: (trace: ActivityTrace) => ReactNode }) {
  const t = useT();
  const q = useActivityTrace(id, { enabled: true });
  if (q.isPending)
    return (
      <div className="flex flex-col gap-2" role="status" aria-label={t("activity.trace.loading")}>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <Notice
        role="alert"
        tone="danger"
        title={t("activity.trace.loadFailed")}
        actions={
          <Button variant="ghost" size="sm" onClick={() => void q.refetch()}>
            {t("common.tryAgain")}
          </Button>
        }
      />
    );
  return (
    <>
      <Section title={t("activity.details.steps")}>
        <TraceSteps trace={q.data} lookups={lookups} onAction={onAction} />
      </Section>
      {children?.(q.data)}
    </>
  );
}

export const STACK = "flex flex-col gap-4";

// ---------------------------------------------------------------- batch

/** A batch's details, under the lines of what it bought: status and time, from the wallet it paid from to where the tokens went, the steps. */
export function BatchDetails({ batch, lookups, onAction }: { batch: BatchSummary; lookups: Lookups; onAction: OnAction }) {
  const d = batch.delivery;
  const to: Party | null =
    (d.mode === "direct" || d.mode === "forward") && d.address
      ? (() => {
          const p = lookups.party(batch.chain, d.address);
          return p.kind === "unknown" && d.label ? { kind: "destination" as const, label: d.label, icon: null, address: d.address } : p;
        })()
      : null;
  // The same query the steps use: the wallet the batch paid from is only in the trace.
  const walletAddress = useActivityTrace(batch.id, { enabled: true }).data?.batch.walletAddress ?? null;
  return (
    <div className={STACK}>
      <Summary usd={null} status={<StatusTag look={healthLook(batch.health, true)} />} at={batch.createdAt} />
      <Route from={walletAddress ? lookups.party(batch.chain, walletAddress) : null} to={to} chain={batch.chain} />
      <Steps id={batch.id} lookups={lookups} onAction={onAction}>
        {(trace) => <Technical txs={traceTransactions(trace)} />}
      </Steps>
    </div>
  );
}

// ---------------------------------------------------------------- deposit or one transaction

export function EntryDetails({ item, lookups, onAction }: { item: Single; lookups: Lookups; onAction: OnAction }) {
  const t = useT();
  const line = useSingleLine(item, lookups, true);

  if (item.kind === "deposit") {
    const d = item.deposit;
    const wallet = lookups.wallet(d.walletId);
    const tx: TxRef[] = d.simulated ? [] : [{ key: d.id, kind: "deposit", chain: d.chain, hash: d.txHash, asset: d.asset }];
    return (
      <div className={STACK}>
        <Summary amount={line.amount} usd={d.usdValue !== null ? formatUsd(d.usdValue) : null} status={line.status} at={d.detectedAt} />
        <Route
          from={d.fromAddress ? lookups.party(d.chain, d.fromAddress) : null}
          to={wallet ? lookups.party(d.chain, wallet.address) : null}
          chain={d.chain}
        />
        <Facts
          rows={[
            [t("activity.details.network"), chainName(d.chain)],
            ...(d.simulated ? [[t("activity.details.kind"), t("status.test")] as [string, ReactNode]] : []),
          ]}
        />
        {d.tooOld && <Notice tone="warning" title={t("activity.details.tooOld")} />}
        {d.status === "confirmed" && <DepositSplitView depositId={d.id} chain={d.chain} />}
        <Technical txs={tx} />
      </div>
    );
  }

  const ex = item.execution;
  const wallet = lookups.wallet(ex.walletId);
  const from = wallet ? lookups.party(ex.chain, wallet.address) : null;
  const sends = ex.kind === "forward" || ex.kind === "withdraw" || (ex.delivery === "direct" && ex.toAddress !== null);
  const to = sends && ex.toAddress ? lookups.party(ex.chain, ex.toAddress) : null;
  const traceable = ex.batchId !== null || ex.parentId !== null;
  const strategy = lookups.strategy(ex.strategyId);
  const facts: [string, ReactNode][] = [[t("activity.details.network"), chainName(ex.chain)]];
  if (strategy) facts.push([t("activity.details.strategy"), strategy]);
  if (ex.feeUsd !== null) facts.push([t("activity.details.fee"), formatUsd(ex.feeUsd)]);
  if (ex.mode === "paper") facts.push([t("activity.details.kind"), t("activity.paper")]);
  const tx: TxRef[] = ex.txHash
    ? [
        {
          key: ex.id,
          kind: ex.kind === "forward" || ex.kind === "withdraw" ? "transfer" : "buy",
          chain: ex.chain,
          hash: ex.txHash,
          asset: ex.assetOut ?? ex.assetIn,
        },
      ]
    : [];
  const actions = availableActions(ex);

  return (
    <div className={STACK}>
      <Summary amount={line.amount} usd={ex.usdValue !== null ? formatUsd(ex.usdValue) : null} status={line.status} at={item.at} />
      {ex.error && (
        <ErrorLine
          text={ex.error}
          tone={ex.status === "failed" ? "danger" : "muted"}
          over={ended(ex.status)}
          code={ex.dvfCode !== undefined ? ex.dvfCode : errorCodeOf(ex.error, ex.errorCode)}
        />
      )}
      {/* The steps below say it for a transfer that follows a buy. */}
      {ex.note && !traceable && <p className="text-muted-foreground">{serverText(ex.note)}</p>}
      <Route from={from} to={to} chain={ex.chain} />
      <Facts rows={facts} />
      {traceable ? (
        <Steps id={ex.id} lookups={lookups} onAction={onAction}>
          {(trace) => <Technical txs={traceTransactions(trace)} />}
        </Steps>
      ) : (
        <Technical txs={tx} />
      )}
      {actions.length > 0 && <Actions ex={ex} actions={actions} onAction={onAction} />}
    </div>
  );
}

const ACTION: Record<RowAction, { label: MessageKey; icon: typeof PlayIcon }> = {
  release: { label: "activity.release", icon: PlayIcon },
  retry: { label: "activity.retry", icon: RotateCcwIcon },
  cancel: { label: "activity.details.cancelTx", icon: XIcon },
};

/** The transaction's own actions, right-aligned; each still asks for confirmation on the page. */
function Actions({ ex, actions, onAction }: { ex: Execution; actions: RowAction[]; onAction: OnAction }) {
  const t = useT();
  // Cancel first (left), the forward-moving action last (right).
  const ordered = [...actions].sort((a, b) => (a === "cancel" ? -1 : b === "cancel" ? 1 : 0));
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {ordered.map((a) => {
        const Icon = ACTION[a].icon;
        return (
          <Button key={a} size="sm" variant={a === "cancel" ? "outline" : "default"} onClick={() => onAction(ex, a)}>
            <Icon data-icon="inline-start" />
            {t(ACTION[a].label)}
          </Button>
        );
      })}
    </div>
  );
}
