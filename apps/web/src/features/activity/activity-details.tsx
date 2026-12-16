import { useRef, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpRightIcon, CircleXIcon, PlayIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ActivityTrace, BatchSummary, ChainKey, Execution } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/close-button";
import { Dialog, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Address } from "@/components/common/address";
import { ExpandableDetails } from "@/components/common/expandable-details";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { useActivityTrace } from "@/hooks/use-activity";
import { chainName } from "@/lib/chains";
import { formatDateTime, formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { traceTransactions, type Lookups, type Party, type TxRef } from "./activity-model";
import { useSingleLine } from "./activity-row";
import { availableActions, type RowAction } from "./execution-actions";
import { healthLook, PartyMark, PartyName, StatusTag, TokenPairMark, useSymbol } from "./feed-parts";
import { TraceSteps } from "./trace-panel";

type OnAction = (ex: Execution, action: RowAction) => void;

interface Props {
  item: FeedItem | null;
  lookups: Lookups;
  onClose: () => void;
  onAction: OnAction;
  /** The row that opened the panel: focus goes back to it on close. */
  opener: HTMLElement | null;
}

/**
 * One entry in full, beside the list on a desktop and from the bottom on a phone: what happened and how much at the top,
 * from and to with their marks, then the steps the money took, then the transactions behind it, folded away.
 */
export function ActivityDetails({ item, lookups, onClose, onAction, opener }: Props) {
  const t = useT();
  // The page drops the opener as it closes the panel; focus goes back after the closing animation, so keep the last one.
  const lastOpener = useRef<HTMLElement | null>(null);
  if (opener) lastOpener.current = opener;
  return (
    <Dialog open={item !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          data-slot="activity-details"
          onCloseAutoFocus={(e) => {
            const back = lastOpener.current;
            if (!back?.isConnected) return;
            e.preventDefault();
            back.focus();
          }}
          className={cn(
            "fixed z-50 flex flex-col bg-popover text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10 outline-none",
            "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-2xl",
            "sm:inset-y-0 sm:right-0 sm:left-auto sm:max-h-none sm:w-[30rem] sm:max-w-[calc(100%-3rem)] sm:rounded-none sm:rounded-l-2xl",
            "duration-200 data-open:animate-in data-open:slide-in-from-bottom sm:data-open:slide-in-from-right data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none",
          )}
        >
          {item && <Body item={item} lookups={lookups} onAction={onAction} />}
          <DialogPrimitive.Close asChild>
            <CloseButton className="absolute top-3 right-3" />
          </DialogPrimitive.Close>
          <DialogDescription className="sr-only">{t("activity.details.description")}</DialogDescription>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}

function Body({ item, lookups, onAction }: { item: FeedItem; lookups: Lookups; onAction: OnAction }) {
  return item.kind === "batch" ? (
    <BatchBody batch={item.batch} lookups={lookups} onAction={onAction} />
  ) : (
    <SingleBody item={item} lookups={lookups} onAction={onAction} />
  );
}

/** Header strip: the row's mark and sentence, so the panel names the same thing the row did. */
function Head({ mark, title }: { mark: ReactNode; title: string }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b py-3 pr-16 pl-4">
      {mark}
      <DialogTitle className="min-w-0 text-base leading-snug font-semibold">{title}</DialogTitle>
    </div>
  );
}

/** The amount as the figure to read first, with its dollar value, status and time under it. */
function Summary({ amount, usd, status, at }: { amount: ReactNode; usd: string | null; status: ReactNode; at: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-2xl leading-tight font-semibold tracking-tight tabular-nums">{amount}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
        {usd && <span className="tabular-nums">{usd}</span>}
        {status}
        <time dateTime={at} className="tabular-nums">
          {formatDateTime(at)}
        </time>
      </p>
    </div>
  );
}

/** From and To, each with its mark, its name and the full address behind a copy and an explorer link. */
function Route({ from, to, chain }: { from: Party | null; to: Party | null; chain: ChainKey }) {
  const t = useT();
  if (!from && !to) return null;
  return (
    <div className="flex flex-col rounded-xl border">
      {from && <PartyLine label={t("activity.details.from")} party={from} chain={chain} />}
      {from && to && (
        <div className="flex h-0 items-center pl-7" aria-hidden="true">
          <span className="flex size-5 items-center justify-center rounded-full border bg-popover text-muted-foreground">
            <ArrowDownIcon className="size-3" />
          </span>
        </div>
      )}
      {to && <PartyLine label={t("activity.details.to")} party={to} chain={chain} divided={from !== null} />}
    </div>
  );
}

function PartyLine({ label, party, chain, divided = false }: { label: string; party: Party; chain: ChainKey; divided?: boolean }) {
  return (
    <div className={cn("flex items-center gap-3 px-3 py-3", divided && "border-t")}>
      <PartyMark party={party} fallback={ArrowUpRightIcon} size="md" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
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

/** A short list of facts: label left, value right. */
function Facts({ rows }: { rows: [string, ReactNode][] }) {
  if (rows.length === 0) return null;
  return (
    <dl className="flex flex-col divide-y rounded-xl border">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 px-3 py-2.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 truncate text-right tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function ErrorLine({ text, tone }: { text: string; tone: "danger" | "muted" }) {
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2.5 break-words",
        tone === "danger" ? "border-danger/40 text-danger" : "text-muted-foreground",
      )}
    >
      <CircleXIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{text}</span>
    </p>
  );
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
  return (
    <li className="flex items-center justify-between gap-3 py-1.5">
      <span className="min-w-0 truncate text-muted-foreground">{t(TX_LABEL[tx.kind], { symbol: symbol ?? "" })}</span>
      <Address value={tx.hash} chain={tx.chain} kind="tx" head={8} tail={6} />
    </li>
  );
}

/** Hashes behind the entry, folded: they are for checking on an explorer, not for reading. */
function Technical({ txs, loading = false }: { txs: TxRef[]; loading?: boolean }) {
  const t = useT();
  if (!loading && txs.length === 0) return null;
  return (
    <ExpandableDetails
      summary={t("activity.details.technical")}
      aside={<span className="text-xs tabular-nums">{txs.length || ""}</span>}
      className="border-t pt-4"
    >
      {loading ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <ul className="flex flex-col">
          {txs.map((tx) => (
            <TxLine key={tx.key} tx={tx} />
          ))}
        </ul>
      )}
    </ExpandableDetails>
  );
}

/** The steps of the batch an entry belongs to, loaded when the panel opens. */
function Steps({ id, lookups, onAction, children }: { id: string; lookups: Lookups; onAction: OnAction; children?: (trace: ActivityTrace) => ReactNode }) {
  const t = useT();
  const q = useActivityTrace(id, { enabled: true });
  if (q.isPending)
    return (
      <div className="flex flex-col gap-2" role="status" aria-label={t("activity.trace.loading")}>
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  if (q.isError)
    return (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <span className="text-danger">{t("activity.trace.loadFailed")}</span>
        <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
          {t("common.tryAgain")}
        </Button>
      </div>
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

function Scroll({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain p-4">{children}</div>
      {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t p-3">{footer}</div>}
    </>
  );
}

// ---------------------------------------------------------------- batch

function BatchBody({ batch, lookups, onAction }: { batch: BatchSummary; lookups: Lookups; onAction: OnAction }) {
  const t = useT();
  const symbol = useSymbol(batch.chain, batch.tokens[0] ?? null);
  const title = batch.buys.total === 1 && symbol ? t("activity.row.bought", { symbol }) : t.plural("activity.row.boughtMany", batch.buys.total);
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
    <>
      <Head mark={<TokenPairMark chain={batch.chain} tokens={batch.tokens} fallback={ArrowUpRightIcon} />} title={title} />
      <Scroll>
        <Summary amount={formatUsd(batch.totalUsd)} usd={null} status={<StatusTag look={healthLook(batch.health, true)} />} at={batch.createdAt} />
        <Route from={walletAddress ? lookups.party(batch.chain, walletAddress) : null} to={to} chain={batch.chain} />
        <Steps id={batch.id} lookups={lookups} onAction={onAction}>
          {(trace) => <Technical txs={traceTransactions(trace)} />}
        </Steps>
      </Scroll>
    </>
  );
}

// ---------------------------------------------------------------- deposit or one transaction

function SingleBody({ item, lookups, onAction }: { item: Exclude<FeedItem, { kind: "batch" }>; lookups: Lookups; onAction: OnAction }) {
  const t = useT();
  const line = useSingleLine(item, lookups, true);
  const title = typeof line.title === "string" ? line.title : "";

  if (item.kind === "deposit") {
    const d = item.deposit;
    const wallet = lookups.wallet(d.walletId);
    const tx: TxRef[] = d.simulated ? [] : [{ key: d.id, kind: "deposit", chain: d.chain, hash: d.txHash, asset: d.asset }];
    return (
      <>
        <Head mark={line.mark} title={title} />
        <Scroll>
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
          <Technical txs={tx} />
        </Scroll>
      </>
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
    <>
      <Head mark={line.mark} title={title} />
      <Scroll footer={actions.length > 0 && <Actions ex={ex} actions={actions} onAction={onAction} />}>
        <Summary amount={line.amount} usd={ex.usdValue !== null ? formatUsd(ex.usdValue) : null} status={line.status} at={item.at} />
        {ex.error && <ErrorLine text={ex.error} tone={ex.status === "failed" ? "danger" : "muted"} />}
        <Route from={from} to={to} chain={ex.chain} />
        <Facts rows={facts} />
        {traceable ? (
          <Steps id={ex.id} lookups={lookups} onAction={onAction}>
            {(trace) => <Technical txs={traceTransactions(trace)} />}
          </Steps>
        ) : (
          <Technical txs={tx} />
        )}
      </Scroll>
    </>
  );
}

const ACTION: Record<RowAction, { label: MessageKey; icon: typeof PlayIcon }> = {
  release: { label: "activity.release", icon: PlayIcon },
  retry: { label: "activity.retry", icon: RotateCcwIcon },
  cancel: { label: "activity.details.cancelTx", icon: XIcon },
};

/** The transaction's own actions; each still asks for confirmation on the page. */
function Actions({ ex, actions, onAction }: { ex: Execution; actions: RowAction[]; onAction: OnAction }) {
  const t = useT();
  // Cancel first (left), the forward-moving action last (right).
  const ordered = [...actions].sort((a, b) => (a === "cancel" ? -1 : b === "cancel" ? 1 : 0));
  return ordered.map((a) => {
    const Icon = ACTION[a].icon;
    return (
      <Button key={a} variant={a === "cancel" ? "outline" : "default"} onClick={() => onAction(ex, a)}>
        <Icon data-icon="inline-start" />
        {t(ACTION[a].label)}
      </Button>
    );
  });
}
