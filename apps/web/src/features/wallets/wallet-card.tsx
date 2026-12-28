import { useState } from "react";
import { Link } from "react-router";
import {
  ArrowDownToLineIcon,
  ArrowRightLeftIcon,
  ArrowUpFromLineIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CoinsIcon,
  FuelIcon,
  HistoryIcon,
  LinkIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  StarIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import { toast } from "sonner";
import { CHAINS, formatUnits, type Balance, type Strategy, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Address } from "@/components/common/address";
import { ChainBadge } from "@/components/common/chain-badge";
import type { CardLayout } from "@/components/common/layout-picker";
import { Notice } from "@/components/common/notice";
import { TokenIcon } from "@/components/common/token-icon";
import { usePrimaryWallets, useSetPrimaryWallet, useUpdateWallet, useWalletBalances, useWalletGas } from "@/hooks/use-wallets";
import { formatDate, formatUsd, timeAgo } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DeleteWalletDialog } from "./delete-wallet-dialog";
import { RenameWalletDialog } from "./rename-wallet-dialog";
import { WalletDetails } from "./wallet-details";
import { walletCardId, walletRole, type WalletRole } from "./wallet-role";

/** A balance that couldn't be read: one plain sentence, when it is tried again, Retry, and the server's detail folded away. */
function BalanceError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  const detail = error instanceof Error ? error.message : null;
  return (
    <div>
      <Notice
        role="alert"
        tone="danger"
        title={t("wallets.card.balanceFailed")}
        detail={t("wallets.card.balanceRetrySoon")}
        actions={
          <Button variant="ghost" size="sm" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" />
            {t("common.tryAgain")}
          </Button>
        }
      />
      {detail && (
        <details className="pl-8 text-xs wrap-anywhere text-muted-foreground">
          <summary className="cursor-pointer select-none">{t("wallets.card.details")}</summary>
          <p className="mt-1">{detail}</p>
        </details>
      )}
    </div>
  );
}

/** Rows shown before "Show all": enough to see what the wallet holds without a long card. */
const VISIBLE_ROWS = 4;

/** The total first, as the number the card is about; the tokens under it, the biggest first. */
function Balances({ wallet, summary = false, assetsOnly = false }: { wallet: Wallet; summary?: boolean; assetsOnly?: boolean }) {
  const t = useT();
  const q = useWalletBalances(wallet.id);
  const [all, setAll] = useState(false);
  if (assetsOnly && !q.data?.length) return null;
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label={t("wallets.card.loadingBalances")}>
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
      </div>
    );
  }
  // No balance yet: a short line, a retry and the detail on demand; never zero, never the SDK's raw text.
  if (q.isError && !q.data) return <BalanceError error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return null;
  const rows: Balance[] = [...q.data].sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t("wallets.card.noBalances")}</p>;
  const total = rows.reduce((sum, b) => sum + (b.usdValue ?? 0), 0);
  // A balance with no price is left out of the total, and the total says so: never counted as a silent zero.
  const unpriced = rows.filter((b) => b.usdValue === null && b.amount !== "0").length;
  const shown = all ? rows : rows.slice(0, VISIBLE_ROWS);
  return (
    <div className="flex flex-col gap-3">
      {!assetsOnly && (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-muted-foreground">{t("wallets.card.totalAvailable")}</span>
          <span className={cn("font-semibold tracking-tight tabular-nums", summary ? "text-lg" : "text-2xl")}>
            {formatUsd(total)}
            {unpriced > 0 && (
              <span className="ml-2 text-xs font-normal tracking-normal text-muted-foreground" title={t("market.unpricedHint")} data-testid="unpriced">
                {t.plural("market.unpriced", unpriced)}
              </span>
            )}
          </span>
          {q.isError && (
            // The last balance read, marked as such: it is not presented as current.
            <Notice
              role="status"
              tone="warning"
              className="text-xs"
              title={t("wallets.card.staleBalance", { when: timeAgo(new Date(q.dataUpdatedAt).toISOString()) })}
              actions={
                <Button variant="link" size="sm" onClick={() => void q.refetch()}>
                  {t("common.tryAgain")}
                </Button>
              }
            />
          )}
        </div>
      )}
      {!summary && (
        <ul className="flex flex-col divide-y">
          {shown.map((b) => (
            <li key={b.asset} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="flex min-w-0 items-center gap-2 font-medium">
                <TokenIcon chain={wallet.chain} asset={b.asset} symbol={b.symbol} size="sm" />
                <span className="truncate">{b.symbol}</span>
              </span>
              <span className="flex shrink-0 items-baseline gap-3 tabular-nums">
                <span>{formatUnits(b.amount, b.decimals, 6)}</span>
                <span className="w-20 text-right text-xs text-muted-foreground" title={b.usdValue === null ? t("market.none") : undefined}>
                  {formatUsd(b.usdValue)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!summary && rows.length > VISIBLE_ROWS && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 h-7 self-start px-2 text-muted-foreground"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
        >
          {all ? t("wallets.card.showLess") : t("wallets.card.showMore", { count: rows.length })}
          <ChevronDownIcon data-icon="inline-end" className={cn(all && "rotate-180")} />
        </Button>
      )}
    </div>
  );
}

const ROLE: Record<WalletRole, { label: MessageKey; variant: "success" | "neutral" | "info" }> = {
  primary: { label: "wallets.card.primary", variant: "neutral" },
  strategy: { label: "wallets.card.roleStrategy", variant: "neutral" },
  shared: { label: "wallets.card.roleShared", variant: "neutral" },
  free: { label: "wallets.card.roleFree", variant: "neutral" },
  vault: { label: "wallets.card.roleVault", variant: "info" },
  archived: { label: "wallets.card.roleArchived", variant: "neutral" },
  watch: { label: "wallets.card.roleWatch", variant: "neutral" },
  unassigned: { label: "wallets.card.roleUnassigned", variant: "neutral" },
};

/** Active or paused as a quiet dot and word; the loud badges are kept for what needs a look (low gas, a contract still confirming). */
function Status({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const gas = useWalletGas(wallet.id, wallet.hasKey);
  return (
    <>
      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={cn("size-1.5 rounded-full", wallet.enabled ? "bg-success" : "bg-warning")} />
        {wallet.enabled ? t("wallets.card.statusActive") : t("home.brief.paused")}
      </span>
      {wallet.hasKey && !gas.isError && gas.data?.runway != null && (
        <span className={cn("inline-flex items-center gap-1 text-xs tabular-nums", gas.data.low ? "text-destructive" : "text-muted-foreground")}>
          <FuelIcon className="size-3.5" aria-hidden="true" />
          {t.plural("home.gas.swaps", gas.data.runway)}
        </span>
      )}
      {gas.data?.low && <Badge variant="danger">{t("home.lowGas.title")}</Badge>}
      {wallet.vault && !wallet.vault.deployed && <Badge variant="info">{t("wallets.card.vaultConfirming")}</Badge>}
    </>
  );
}

/** What is left on a free wallet stays the owner's: said only when there is something. */
function FreeNote({ walletId }: { walletId: string }) {
  const t = useT();
  const balances = useWalletBalances(walletId);
  return t(balances.data?.some((b) => (b.usdValue ?? 0) >= 0.01) ? "wallets.card.freeMoneyNote" : "wallets.card.freeNote");
}

/** Whose deposit address it was: money sent to it from old notes reaches whoever has it now. */
export function UsedBefore({ before }: { before: NonNullable<Wallet["use"]>["before"] }) {
  const t = useT();
  return (
    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {t("wallets.card.usedBefore", { names: before.map((b) => t("wallets.card.usedUntil", { name: b.name, date: formatDate(b.until) })).join(", ") })}
    </p>
  );
}

interface WalletCardProps {
  layout?: CardLayout;
  wallet: Wallet;
  /** The strategies in use at this address: they are listed on the card. */
  strategies?: Strategy[] | undefined;
  /** Strategies for which this is the wallet on another chain of their basket (a lane). */
  lanes?: Strategy[] | undefined;
  /** Closed strategies that took their deposits here: when they are all it has, the wallet is "Archived". */
  archived?: Strategy[] | undefined;
  onSend: (w: Wallet) => void;
  /** Send everything: for a wallet no strategy uses, to a strategy's wallet or a saved address. */
  onSendAll: (w: Wallet) => void;
  onReceive: (w: Wallet) => void;
  onReveal: (w: Wallet) => void;
  /** For a wallet no strategy uses: put its money to work. */
  onAttach?: ((w: Wallet) => void) | undefined;
  /** Turn some of its free balances into one asset and send it somewhere. */
  onConvert?: ((w: Wallet) => void) | undefined;
  /** Solana wallets: give back the rent deposit of their empty token accounts. */
  onReclaim?: ((w: Wallet) => void) | undefined;
}

function WalletActions({ wallet, layout, onReceive, onSend }: Pick<WalletCardProps, "wallet" | "layout" | "onReceive" | "onSend">) {
  const t = useT();
  const list = layout === "list";
  const canReceive = wallet.role === "deposit" && wallet.keySource !== "watch";
  return (
    (canReceive || wallet.hasKey) && (
      <div className={cn("grid auto-cols-fr grid-flow-col gap-2", list ? "lg:flex lg:justify-end" : "mt-auto")}>
        {canReceive && (
          <Button
            variant="secondary"
            size={layout === "cards" ? "lg" : "default"}
            onClick={() => onReceive(wallet)}
            aria-label={t("wallets.card.receiveAria", { label: wallet.label })}
          >
            <ArrowDownToLineIcon data-icon="inline-start" />
            {t("wallets.card.receive")}
          </Button>
        )}
        {wallet.hasKey && (
          <Button size={layout === "cards" ? "lg" : "default"} onClick={() => onSend(wallet)} aria-label={t("wallets.card.sendAria", { label: wallet.label })}>
            <ArrowUpFromLineIcon data-icon="inline-start" />
            {t("wallets.transfer.button")}
          </Button>
        )}
      </div>
    )
  );
}
function WalletContext({
  wallet,
  role,
  list,
  onAttach,
  strategies,
  lanes,
  listed,
}: Pick<WalletCardProps, "wallet" | "onAttach"> & { role: WalletRole; list: boolean; strategies: Strategy[]; lanes: Strategy[]; listed: Strategy[] }) {
  const t = useT();
  const before = wallet.use?.before ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {" "}
      <div className="flex min-w-0 flex-col gap-2">
        {!list && <Address value={wallet.address} chain={wallet.chain} head={10} tail={8} />}
        {listed.length > 0 && (
          <p className="text-sm [overflow-wrap:anywhere]">
            <span className="text-muted-foreground">{t(strategies.length > 0 ? "wallets.card.strategies" : "wallets.card.closedStrategies")}: </span>
            {listed.map((s) => s.name).join(" · ")}
          </p>
        )}
        {lanes.length > 0 && (
          <p className="text-sm [overflow-wrap:anywhere]">
            <span className="text-muted-foreground">{t("wallets.card.laneOf")}: </span>
            {lanes.map((s) => s.name).join(" · ")}
          </p>
        )}
        {before.length > 0 && <UsedBefore before={before} />}
      </div>
      {(role === "unassigned" || role === "free") && wallet.hasKey && (
        <div className="relative flex items-center gap-3 rounded-xl bg-muted/50 px-4 py-3 transition-colors has-[button]:pr-10 has-[button:hover]:bg-primary/10">
          <LinkIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {onAttach && (
              <button
                type="button"
                className="self-start text-left text-sm font-semibold text-link outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
                onClick={() => onAttach(wallet)}
                aria-label={t("wallets.card.attachAria", { label: wallet.label })}
                aria-describedby={`attach-note-${wallet.id}`}
              >
                {t("wallets.card.attach")}
                <ChevronRightIcon aria-hidden="true" className="absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted-foreground" />
              </button>
            )}
            <p id={`attach-note-${wallet.id}`} className="text-[13px] leading-snug text-muted-foreground">
              {role === "free" ? <FreeNote walletId={wallet.id} /> : t("wallets.card.unusedNote")}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
export function WalletCard({
  layout = "cards",
  wallet,
  strategies = [],
  lanes = [],
  archived = [],
  onSend,
  onSendAll,
  onReceive,
  onReveal,
  onAttach,
  onConvert,
  onReclaim,
}: WalletCardProps) {
  const t = useT();
  const update = useUpdateWallet();
  const primary = usePrimaryWallets();
  const setPrimary = useSetPrimaryWallet();
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const list = layout === "list";
  const [details, setDetails] = useState(false);
  const collapsed = list && !expanded && !details;
  const isPrimary = primary.data?.primary.some((p) => p.chain === wallet.chain && p.walletId === wallet.id) ?? false;
  const role = walletRole({ wallet, strategies: [...strategies, ...lanes], archived, isPrimary });
  const roleMeta = ROLE[role];

  // The server says whose address it was, and until when; an older one leaves it to the closed strategies.
  const before = wallet.use?.before ?? [];
  const listed = strategies.length > 0 || lanes.length > 0 ? strategies : before.length > 0 ? [] : archived;
  // A lane wallet holds its strategy's pot on that chain and what is owed to its other lanes: nothing offers to empty it, and it
  // is not where a closed strategy's money returns.
  const isLane = lanes.length > 0;

  const actions = <WalletActions layout={layout} wallet={wallet} onReceive={onReceive} onSend={onSend} />;
  function togglePause() {
    const enabled = !wallet.enabled;
    update.mutate({ id: wallet.id, enabled }, { onSuccess: () => toast.success(enabled ? t("wallets.card.enabled") : t("wallets.card.pausedToast")) });
  }

  return (
    <Card
      id={walletCardId(wallet.id)}
      tabIndex={-1}
      className={cn(
        "min-w-0 scroll-mt-24 rounded-3xl outline-none target:ring-2 target:ring-primary/45 focus-visible:ring-2 focus-visible:ring-ring/50 [--card-spacing:--spacing(5)] sm:[--card-spacing:--spacing(6)]",
        !wallet.enabled && "opacity-80",
        layout !== "cards" && "rounded-2xl [--card-spacing:--spacing(4)] sm:[--card-spacing:--spacing(4)]",
        list && "grid items-center gap-x-4 gap-y-3 px-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.75fr)_auto_auto]",
      )}
    >
      <CardHeader className={cn("gap-2 has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto]", list && "px-0")}>
        <CardTitle className="min-w-0 text-base">
          <span className="line-clamp-2 [overflow-wrap:anywhere]" title={wallet.label}>
            {wallet.label}
          </span>
        </CardTitle>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
          <ChainBadge chain={wallet.chain} />
          <Badge variant={roleMeta.variant}>
            {role === "primary" && <StarIcon aria-hidden="true" />}
            {t(roleMeta.label)}
          </Badge>
          <Status wallet={wallet} />
        </div>
        {/* Manage sits at the end of the header line, where the menu is on a strategy card. */}
        <CardAction>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="relative text-muted-foreground after:absolute after:-inset-1.5 after:content-[''] hover:text-foreground"
                title={t("wallets.card.manage")}
                aria-label={t("wallets.card.actions", { label: wallet.label })}
              >
                <SlidersHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
              {wallet.hasKey && !isLane && (
                <DropdownMenuItem onSelect={() => onSendAll(wallet)}>
                  <ArrowUpFromLineIcon /> {t("wallets.card.sendAll")}
                </DropdownMenuItem>
              )}
              {wallet.hasKey && onConvert && (
                <DropdownMenuItem onSelect={() => onConvert(wallet)}>
                  <ArrowRightLeftIcon /> {t("convert.menu")}
                </DropdownMenuItem>
              )}
              {wallet.hasKey && onReclaim && CHAINS[wallet.chain].kind === "solana" && (
                <DropdownMenuItem onSelect={() => onReclaim(wallet)}>
                  <CoinsIcon /> {t("wallets.reclaim.menu")}
                </DropdownMenuItem>
              )}
              {!isPrimary && !isLane && wallet.hasKey && wallet.role !== "vault" && (
                // Where a closed strategy's money is returned to on this chain: the owner's choice, never set by itself.
                <DropdownMenuItem
                  onSelect={() =>
                    setPrimary.mutate(
                      { chain: wallet.chain, walletId: wallet.id },
                      { onSuccess: () => toast.success(t("wallets.card.primarySet", { label: wallet.label })) },
                    )
                  }
                >
                  <StarIcon /> {t("wallets.card.setPrimary")}
                </DropdownMenuItem>
              )}
              {onAttach && (
                <DropdownMenuItem onSelect={() => onAttach(wallet)}>
                  <LinkIcon /> {t("wallets.card.attach")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem asChild>
                <Link to={`/activity?chain=${wallet.chain}`}>
                  <HistoryIcon /> {t("wallets.card.viewHistory")}
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <PencilIcon /> {t("wallets.card.rename")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={update.isPending} onSelect={togglePause}>
                {wallet.enabled ? <PauseIcon /> : <PlayIcon />} {t(wallet.enabled ? "wallets.card.pauseWallet" : "wallets.card.resumeWallet")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDetails(true)}>
                <WrenchIcon /> {t("wallets.card.technical")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                <Trash2Icon /> {t("strategies.card.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CardAction>
      </CardHeader>
      {list && (
        <>
          <div className="min-w-0">
            <Address value={wallet.address} chain={wallet.chain} head={8} tail={6} />
            {collapsed && listed.length > 0 && <p className="mt-1 truncate text-xs text-muted-foreground">{listed.map((s) => s.name).join(" · ")}</p>}
          </div>
          <Balances wallet={wallet} summary />
          <div>{actions}</div>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            aria-expanded={!collapsed}
            aria-label={t("wallets.receive.overview") + " · " + wallet.label}
            onClick={() => {
              setDetails(false);
              setExpanded(collapsed);
            }}
          >
            <span className="lg:sr-only">{t("wallets.receive.overview")}</span>
            <ChevronDownIcon className={cn(!collapsed && "rotate-180")} />
          </Button>
        </>
      )}
      {!collapsed && (
        <CardContent className={cn("flex flex-1 flex-col gap-4", list && "col-span-full grid items-start border-t px-0 pt-4 lg:grid-cols-2")}>
          <Balances wallet={wallet} assetsOnly={list} />
          <WalletContext wallet={wallet} role={role} list={list} strategies={strategies} lanes={lanes} listed={listed} onAttach={onAttach} />
          {!list && actions}
          <WalletDetails wallet={wallet} open={details} onOpenChange={setDetails} onReveal={onReveal} />
        </CardContent>
      )}
      <RenameWalletDialog wallet={wallet} open={renaming} onOpenChange={setRenaming} />
      <DeleteWalletDialog wallet={wallet} users={[...strategies, ...lanes]} isPrimary={isPrimary} open={deleting} onOpenChange={setDeleting} />
    </Card>
  );
}
