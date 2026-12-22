import type { ReactNode } from "react";
import { ArrowDownToLineIcon, ArrowUpRightIcon, ClockIcon, CoinsIcon, FuelIcon, RepeatIcon } from "lucide-react";
import { NATIVE, type Deposit, type Execution } from "@diversify/shared";
import type { FeedItem } from "@/hooks/use-activity-feed";
import { formatClock, formatFeeUsd, formatUsd } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import type { Lookups, Party } from "./activity-model";
import { FeedRow } from "./feed-row";
import { depositLook, executionLook, FeedLine, GlyphMark, PartyMark, PartyName, partyText, SignedAmount, StatusTag, TokenMark, useSymbol } from "./feed-parts";
import { summaryItems } from "./split-model";

export type Single = Extract<FeedItem, { kind: "deposit" | "execution" }>;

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

/** A deposit keeps its dollar value on a phone too, on a line of its own. */
function depositMeta(usd: number | null, at: string): ReactNode {
  const time = formatClock(at);
  if (usd === null) return time;
  return (
    <>
      <span className="max-sm:block">
        {formatUsd(usd)}
        <span className="max-sm:hidden"> · </span>
      </span>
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
  const items = d.summary ? summaryItems(d.summary, d.usdValue) : null;
  // May be the strategy's own money arriving from its other chain: not called a deposit and not added with a plus.
  if (d.lane)
    return {
      mark: <GlyphMark icon={ArrowDownToLineIcon} chain={d.chain} />,
      title: wallet ? t("activity.row.receivedOn", { wallet }) : t("activity.row.received"),
      status: <StatusTag look={{ tone: "info", icon: ClockIcon, label: "activity.move.state.checking" }} />,
      sub: <span className="min-w-0 truncate">{t("activity.row.checkingNote")}</span>,
      amount: <SignedAmount chain={d.chain} asset={d.asset} amount={d.amount} sign={null} short={!full} />,
      meta: depositMeta(d.usdValue, d.detectedAt),
    };
  return {
    mark: <GlyphMark icon={ArrowDownToLineIcon} chain={d.chain} />,
    title: wallet ? t("activity.row.depositTo", { wallet }) : t("activity.row.deposit"),
    status: <StatusTag look={depositLook(d.tooOld ? "too_old" : d.status, full)} compact={!full} />,
    // Where it went says more than who sent it, which the details keep.
    sub: items ? (
      <span className="min-w-0">
        {[
          ...items.map((i) => t(`activity.split.gist.${i.kind}`, { usd: formatFeeUsd(i.usd), of: formatUsd(d.usdValue) })),
          ...(d.simulated ? [t("status.test")] : []),
        ].join(" · ")}
      </span>
    ) : (
      <From party={d.fromAddress ? lookups.party(d.chain, d.fromAddress) : null} extra={d.simulated ? t("status.test") : null} />
    ),
    amount: <SignedAmount chain={d.chain} asset={d.asset} amount={d.amount} sign="+" short={!full} />,
    meta: depositMeta(d.usdValue, d.detectedAt),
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
  open: boolean;
  instantClose: boolean;
  onToggle: (button: HTMLElement) => void;
  /** The entry in full, shown under the row while it is open. */
  details: ReactNode;
}

/** One deposit or one transaction: its mark, what happened and with whom, the amount; opens in place into its details and actions. */
export function ActivityRow({ item, lookups, open, instantClose, onToggle, details }: Props) {
  const line = useSingleLine(item, lookups);
  return (
    <FeedRow
      open={open}
      instantClose={instantClose}
      onToggle={onToggle}
      line={<FeedLine {...line} />}
      details={details}
      testId={item.kind === "deposit" ? `deposit-${item.deposit.id}` : `execution-${item.execution.id}`}
    />
  );
}
