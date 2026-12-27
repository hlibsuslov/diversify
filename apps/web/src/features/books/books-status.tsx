import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { CircleCheckIcon, ClockIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { NATIVE, type BooksMismatch, type BooksReport, type ChainKey, type StuckOperation } from "@diversify/shared";
import { Address } from "@/components/common/address";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { Notice } from "@/components/common/notice";
import { TokenAmount } from "@/components/common/token-amount";
import { Button } from "@/components/ui/button";
import { RadioRows } from "@/features/strategies/strategy-ui";
import { chainShortName } from "@/features/wallets/chain-names";
import { useBooks, useDismissGap, useRepair } from "@/hooks/use-books";
import { useLookups } from "@/hooks/use-lookups";
import { timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { ACTION_ROUTE, claimed, groupStuck, needsAttention } from "./books-model";

/** Whether every strategy's money adds up, in a few words. */
function useVerdict(r: BooksReport): string {
  const t = useT();
  if (!r.agree) return t("books.disagree");
  return r.stuck.length > 0 ? t.plural("books.stuck", r.stuck.length) : t("books.agree");
}

/** A warning row on Home while the books don't agree or an operation needs the owner; absent otherwise. */
export function BooksNotice() {
  const books = useBooks();
  return books.data && needsAttention(books.data) ? <NoticeRow report={books.data} /> : null;
}

function NoticeRow({ report }: { report: BooksReport }) {
  const t = useT();
  const title = useVerdict(report);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Notice
        role="region"
        aria-label={title}
        tone={report.agree ? "warning" : "danger"}
        title={title}
        actions={
          <Button variant="link" onClick={() => setOpen(true)}>
            {t("home.attention.review")}
          </Button>
        }
      />
      <BooksDialog report={report} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The same verdict where the engine's log is, also when all is well. */
export function BooksLine() {
  const t = useT();
  const books = useBooks();
  const [open, setOpen] = useState(false);
  if (!books.data?.checkedAt) return null;
  return <Line report={books.data} open={open} onOpenChange={setOpen} label={t("books.title")} />;
}

function Line({ report, label, ...dialog }: { report: BooksReport; label: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const verdict = useVerdict(report);
  const Icon = needsAttention(report) ? TriangleAlertIcon : CircleCheckIcon;
  return (
    <>
      <Button variant="ghost" size="sm" className="self-start" aria-label={`${label}: ${verdict}`} onClick={() => dialog.onOpenChange(true)}>
        <Icon data-icon="inline-start" className={needsAttention(report) ? "text-warning" : "text-success"} />
        {verdict}
        <span className="font-normal text-muted-foreground">{timeAgo(report.checkedAt)}</span>
      </Button>
      <BooksDialog report={report} {...dialog} />
    </>
  );
}

function BooksDialog({ report, open, onOpenChange }: { report: BooksReport; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const [settling, setSettling] = useState<Settling | null>(null);
  const verdict = useVerdict(report);
  const close = () => onOpenChange(false);
  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        size="md"
        figure={<Mascot mood="check" live="once" className="size-14" />}
        title={t("books.title")}
        description={`${verdict} · ${timeAgo(report.checkedAt)}`}
      >
        <div className="flex flex-col gap-4">
          {needsAttention(report) && (
            <ul className="divide-y divide-border/70">
              {report.mismatches.map((m) => (
                <MismatchRow key={`${m.kind}:${m.strategyId ?? m.walletId}:${m.asset}`} mismatch={m} onSettle={setSettling} />
              ))}
              {groupStuck(report.stuck).map((g) => (
                <StuckRow key={`${g[0]?.id}:${g[0]?.asset}`} group={g} onSettle={setSettling} onLeave={close} />
              ))}
            </ul>
          )}
          {report.unbacked.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
              {report.unbacked.map((u) => (
                <li key={`${u.strategyId}:${u.asset}`} className="flex flex-wrap items-baseline gap-x-2">
                  <TokenAmount chain={u.chain} asset={u.asset} amount={u.amount} icon={false} />
                  <span>
                    {t(u.asset === NATIVE ? "books.unbackedFees" : "books.unbacked")} · {u.strategyName}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>
      {settling && <SettleDialog key={settling.id} item={settling} onClose={() => setSettling(null)} />}
    </>
  );
}

/** One thing to look at: whose it is and how much, what is wrong, and the one action. */
function Row({
  name,
  chain,
  asset,
  amount,
  children,
  action,
}: {
  name: string;
  chain: ChainKey;
  asset: string | null;
  amount: string | null;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 first:pt-0">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-medium">
          <span className="min-w-0 truncate">{name}</span>
          {amount !== null && <TokenAmount chain={chain} asset={asset} amount={amount} icon={false} />}
        </span>
        <span className="text-sm text-muted-foreground">{children}</span>
      </div>
      {action}
    </li>
  );
}

function MismatchRow({ mismatch: m, onSettle }: { mismatch: BooksMismatch; onSettle: (s: Settling) => void }) {
  const t = useT();
  const lookups = useLookups();
  const name = m.strategyName ?? (m.walletId ? lookups.wallet(m.walletId)?.label : undefined) ?? chainShortName(m.chain);
  return (
    <Row
      name={name}
      chain={m.chain}
      asset={m.asset}
      amount={m.amount}
      action={
        m.executionIds.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onSettle({ kind: "orphans", id: m.executionIds.join(), ids: m.executionIds, chain: m.chain, asset: m.asset, amount: m.amount, txHash: null })
            }
          >
            {t("books.action.return_to_pot")}
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link to={m.kind === "shortfall" ? "/wallets" : `/activity?strategy=${m.strategyId ?? ""}`}>{t("books.action.open")}</Link>
          </Button>
        )
      }
    >
      {t(`books.mismatch.${m.kind}`)}
    </Row>
  );
}

function StuckRow({ group, onSettle, onLeave }: { group: StuckOperation[]; onSettle: (s: Settling) => void; onLeave: () => void }) {
  const t = useT();
  const lookups = useLookups();
  const dismiss = useDismissGap();
  const s = group[0];
  if (!s) return null;
  const { action, asset, amount } = s;
  const oldest = group.reduce((a, b) => (a.since < b.since ? a : b)).since;
  return (
    <Row
      name={`${s.strategyName ?? (s.kind === "scan" && s.walletId ? lookups.wallet(s.walletId)?.label : undefined) ?? chainShortName(s.chain)}${group.length > 1 ? ` ×${group.length}` : ""}`}
      chain={s.chain}
      asset={asset}
      amount={claimed(group)}
      action={
        action === "return_to_pot" || action === "settle_withdrawal" ? (
          asset !== null &&
          amount !== null && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                onSettle({ kind: action === "return_to_pot" ? "buy" : "withdrawal", id: s.id, ids: [s.id], chain: s.chain, asset, amount, txHash: s.txHash })
              }
            >
              {t(`books.action.${action}`)}
            </Button>
          )
        ) : action === "dismiss" ? (
          <Button variant="outline" size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate(s.id)}>
            {t("books.action.dismiss")}
          </Button>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link to={ACTION_ROUTE[action]} onClick={onLeave}>
              {t(`books.action.${action}`)}
            </Link>
          </Button>
        )
      }
    >
      {amount === null && s.symbol ? `${s.symbol}: ` : null}
      {t(`books.reason.${s.reason}`)}
      {s.reason === "deposits_unchecked" && s.detail ? ` · ${t("books.blocks", { range: s.detail.replace("-", "–") })}` : null}
      <span className="inline-flex items-center gap-1 whitespace-nowrap">
        &nbsp;·
        <ClockIcon className="size-3" aria-hidden="true" />
        {timeAgo(oldest)}
      </span>
    </Row>
  );
}

interface Settling {
  /** orphans: nothing of them can land. buy, withdrawal: the owner says what the explorer shows. */
  kind: "orphans" | "buy" | "withdrawal";
  id: string;
  ids: string[];
  chain: ChainKey;
  asset: string;
  amount: string;
  txHash: string | null;
}
type Seen = "absent" | "sent";

function SettleDialog({ item, onClose }: { item: Settling; onClose: () => void }) {
  const t = useT();
  const repair = useRepair();
  const [seen, setSeen] = useState<Seen | "">("");
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(item.kind === "withdrawal" ? "books.settle.withdrawal" : "books.settle.pot")}
      description={<TokenAmount chain={item.chain} asset={item.asset} amount={item.amount} icon={false} />}
      confirmLabel={t(item.kind === "withdrawal" ? "books.action.settle_withdrawal" : "books.action.return_to_pot")}
      variant="warning"
      pending={repair.isPending}
      // Money that did land and is given back would be spent twice: only the answer "not there" returns it.
      disabled={item.kind !== "orphans" && (seen === "" || (item.kind === "buy" && seen === "sent"))}
      onConfirm={async () => {
        setFailure(null);
        try {
          const done = await repair.mutateAsync({
            executionIds: item.ids,
            ...(seen === "absent" ? { expiredVerified: item.ids } : {}),
            ...(seen === "sent" ? { sentVerified: item.ids } : {}),
          });
          if (done.applied === 0) throw new Error(serverText(done.skipped[0]?.reason) ?? t("common.unknownError"));
          toast.success(t("books.settle.done"));
        } catch (err) {
          setFailure(err instanceof Error ? err.message : t("common.unknownError"));
          throw err;
        }
      }}
    >
      {item.kind !== "orphans" && (
        <div className="flex flex-col gap-3 text-left">
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            {t("books.settle.question")}
            {item.txHash && <Address value={item.txHash} chain={item.chain} kind="tx" />}
          </p>
          <RadioRows<Seen>
            label={t("books.settle.question")}
            value={seen}
            onValueChange={setSeen}
            choices={[
              { value: "absent", label: t("books.settle.absent"), hint: t("books.settle.absentHint") },
              { value: "sent", label: t("books.settle.sent"), hint: t(item.kind === "buy" ? "books.settle.sentBuyHint" : "books.settle.sentHint") },
            ]}
          />
        </div>
      )}
      {failure && <Notice role="alert" tone="danger" title={failure} />}
    </ConfirmDialog>
  );
}
