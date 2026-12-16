import type { ReactNode } from "react";
import { ArrowDownToLineIcon, ArrowUpRightIcon, CoinsIcon, FuelIcon, RepeatIcon } from "lucide-react";
import { NATIVE, type Deposit, type Execution } from "@diversify/shared";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { formatClock, formatUsd } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import type { Lookups, Party } from "./activity-model";
import { ExecutionActions, type RowAction } from "./execution-actions";
import { depositLook, executionLook, FeedLine, GlyphMark, PartyMark, PartyName, partyText, SignedAmount, StatusTag, TokenMark, useSymbol } from "./feed-parts";

type Single = Exclude<FeedItem, { kind: "batch" }>;

/** "$12.40 · 14:05": the dollar value next to the time, when the figure above is in tokens. */
export function metaLine(usd: number | null, at: string): ReactNode {
  const time = formatClock(at);
  if (usd === null) return time;
  // A phone keeps the time only: the dollar value is one tap away and the sentence needs the room.
  return (
    <>
      <span className="max-sm:hidden">{`${formatUsd(usd)} · `}</span>
      {time}
    </>
  );
}

/** "from X" under the sentence, so the row says both ends of a movement. */
function From({ party, extra }: { party: Party | string | null; extra?: string | null }) {
  const t = useT();
  return (
    <>
      {party !== null && (
        <span className="min-w-0 truncate">
          {`${t("activity.row.from")} `}
          {typeof party === "string" ? party : <PartyName party={party} />}
        </span>
      )}
      {extra && <span className="shrink-0">{party !== null ? `· ${extra}` : extra}</span>}
    </>
  );
}

/** The line under a buy: where it was paid from (strategy or Manual) and, when the swap paid someone directly, who. */
function BuySub({ ex, lookups }: { ex: Execution; lookups: Lookups }) {
  const t = useT();
  const source = lookups.strategy(ex.strategyId) ?? (ex.kind === "manual_buy" ? t("activity.manual") : (lookups.wallet(ex.walletId)?.label ?? ""));
  const paidTo = ex.delivery === "direct" && ex.toAddress ? lookups.party(ex.chain, ex.toAddress) : null;
  return (
    <>
      <span className="truncate">{source}</span>
      {paidTo && (
        <>
          <span aria-hidden="true" className="shrink-0">
            →
          </span>
          <span className="sr-only">{t("activity.arrowTo")}</span>
          <PartyName party={paidTo} />
        </>
      )}
      {ex.mode === "paper" && <span className="shrink-0">{t("activity.paperSuffix")}</span>}
    </>
  );
}

function depositLine(d: Deposit, lookups: Lookups, t: Translate, full: boolean) {
  const wallet = lookups.wallet(d.walletId)?.label;
  return {
    mark: <GlyphMark icon={ArrowDownToLineIcon} chain={d.chain} />,
    title: wallet ? t("activity.row.depositTo", { wallet }) : t("activity.row.deposit"),
    status: <StatusTag look={depositLook(d.status, full)} compact={!full} />,
    sub: <From party={d.fromAddress ? lookups.party(d.chain, d.fromAddress) : null} extra={d.simulated ? t("status.test") : null} />,
    amount: <SignedAmount chain={d.chain} asset={d.asset} amount={d.amount} sign="+" short={!full} />,
    meta: metaLine(d.usdValue, d.detectedAt),
  };
}

/** The pieces of one row for a deposit or a single transaction; `full` for the details panel (exact amount, status even when done). */
export function useSingleLine(item: Single, lookups: Lookups, full = false) {
  const t = useT();
  const ex = item.kind === "execution" ? item.execution : null;
  const boughtSymbol = useSymbol(ex?.chain ?? "ethereum", ex?.assetOut ?? null);
  if (item.kind === "deposit") return depositLine(item.deposit, lookups, t, full);
  const e = item.execution;
  const wallet = lookups.wallet(e.walletId)?.label ?? null;
  const paper = e.mode === "paper" ? t("activity.paper") : null;
  const status = <StatusTag look={executionLook(e.status, full)} compact={!full} />;
  const meta = metaLine(e.usdValue, item.at);

  if (e.kind === "forward" || e.kind === "withdraw") {
    const to = e.toAddress ? lookups.party(e.chain, e.toAddress) : null;
    const dest = to ? partyText(to) : t("activity.anAddress");
    return {
      mark: <PartyMark party={to} chain={e.chain} fallback={ArrowUpRightIcon} />,
      title: t(e.kind === "forward" ? "activity.row.sentTo" : "activity.row.withdrewTo", { dest }),
      status,
      sub: <From party={wallet} extra={paper} />,
      amount: <SignedAmount chain={e.chain} asset={e.assetIn} amount={e.amountIn} sign="-" short={!full} />,
      meta,
    };
  }
  if (e.kind === "close_accounts") {
    return {
      mark: <GlyphMark icon={CoinsIcon} chain={e.chain} />,
      title: t("activity.row.reclaimed"),
      status,
      sub: <From party={null} extra={wallet} />,
      amount: <SignedAmount chain={e.chain} asset={NATIVE} amount={e.actualOut ?? e.amountIn} sign="+" short={!full} />,
      meta,
    };
  }
  // Buys and gas top-ups: what came in once it is in; until then, what goes in.
  const received = e.status === "confirmed" && e.assetOut ? (e.actualOut ?? e.expectedOut) : null;
  const minimum = received !== null && e.actualOut !== null && e.outMeasured === false && e.mode === "live";
  const amount: ReactNode = received ? (
    <span className="inline-flex items-center gap-1">
      {minimum && (
        <span role="img" title={t("activity.guaranteedMin")} aria-label={t("activity.guaranteedMin")} className="text-muted-foreground">
          ≥
        </span>
      )}
      <SignedAmount chain={e.chain} asset={e.assetOut} amount={received} sign="+" short={!full} />
    </span>
  ) : (
    <SignedAmount chain={e.chain} asset={e.assetIn} amount={e.amountIn} sign={null} short={!full} />
  );
  if (e.kind === "gas_topup") {
    return {
      mark: <GlyphMark icon={FuelIcon} chain={e.chain} />,
      title: t("status.kind.gas_topup"),
      status,
      sub: <From party={null} extra={[wallet, paper].filter(Boolean).join(" · ") || null} />,
      amount,
      meta,
    };
  }
  return {
    mark: e.assetOut ? <TokenMark chain={e.chain} asset={e.assetOut} /> : <GlyphMark icon={RepeatIcon} chain={e.chain} />,
    title: boughtSymbol ? t("activity.row.bought", { symbol: boughtSymbol }) : t("activity.row.buy"),
    status,
    sub: <BuySub ex={e} lookups={lookups} />,
    amount,
    meta,
  };
}

interface Props {
  item: Single;
  lookups: Lookups;
  onOpen: (opener: HTMLElement) => void;
  onAction: (ex: Execution, action: RowAction) => void;
}

/** One deposit or one transaction: its mark, what happened and with whom, the amount, and its actions at the end. */
export function ActivityRow({ item, lookups, onOpen, onAction }: Props) {
  const line = useSingleLine(item, lookups);
  const execution = item.kind === "execution" ? item.execution : null;
  return (
    <FeedRow
      onOpen={onOpen}
      line={<FeedLine {...line} />}
      trailing={execution && <ExecutionActions execution={execution} onAction={onAction} />}
      testId={item.kind === "deposit" ? `deposit-${item.deposit.id}` : `execution-${item.execution.id}`}
    />
  );
}

/** The row frame: the whole line opens the details; the last 32 px column holds the row's own control or stays empty. */
export function FeedRow({
  onOpen,
  line,
  trailing,
  below,
  testId,
}: {
  onOpen: (opener: HTMLElement) => void;
  line: ReactNode;
  trailing?: ReactNode;
  below?: ReactNode;
  testId?: string;
}) {
  return (
    <li data-feed-row={testId}>
      <div className="-mx-2 flex items-center gap-1 rounded-lg px-2 transition-colors has-[>button:first-child:hover]:bg-muted/50">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={(e) => onOpen(e.currentTarget)}
          className="flex min-h-16 min-w-0 flex-1 items-center rounded-md py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {line}
        </button>
        <span className="flex w-8 shrink-0 items-center justify-center">{trailing}</span>
      </div>
      {below}
    </li>
  );
}
