import { LayoutGridIcon, Grid3x3Icon, ListIcon } from "lucide-react";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useState, type ReactNode } from "react";
import { CHAINS, type ChainKey, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { SectionHead } from "@/components/common/section";
import { ErrorPage, ErrorState } from "@/components/common/states";
import { useAddressBook } from "@/hooks/use-address-book";
import { useOverview } from "@/hooks/use-overview";
import { useArchivedStrategies, useStrategies } from "@/hooks/use-strategies";
import { useEmptyUnused, usePrimaryWallets, useSetPrimaryWallet, useWallets } from "@/hooks/use-wallets";
import { Notice } from "@/components/common/notice";
import { MAINNET_KEYS, ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { useT } from "@/lib/i18n";
import { AttachDialog } from "./attach-dialog";
import { ContractWalletCard } from "./contract-wallet-card";
import { CreateWalletDialog } from "./create-wallet-dialog";
import { ReceiveCard } from "./receive-card";
import { ReceiveDialog } from "./receive-dialog";
import { ReclaimDialog } from "./reclaim-dialog";
import { RevealKeyDialog } from "./reveal-key-dialog";
import { SecuritySummary } from "./security-summary";
import { SendToCard } from "./send-to-card";
import { WalletCard } from "./wallet-card";
import { walletDepositLinks } from "./wallet-deposit-links";
import { WalletTree } from "./wallet-tree";
import { groupWallets, isIndexZero } from "./wallet-groups";
import { strategiesOf } from "./wallet-role";
import type { SendMode } from "./send-model";
import { WithdrawDialog } from "./withdraw-dialog";
import { TransferRequests } from "./transfer-requests";
import { ConvertDialog } from "./convert-dialog";

/** Networks the panel works with: the enabled ones, or (while that is unknown) the ones that already have a wallet. */
function usableChains(enabled: ChainKey[] | null, wallets: Wallet[]): ChainKey[] {
  const real = (k: ChainKey) => CHAINS[k].kind !== "mock";
  const keys = enabled ?? (wallets.length > 0 ? ORDERED_CHAIN_KEYS.filter((k) => wallets.some((w) => w.chain === k)) : MAINNET_KEYS);
  return keys.filter(real);
}

const layouts = { cards: LayoutGridIcon, dense: Grid3x3Icon, list: ListIcon };
type Layout = keyof typeof layouts;
const layoutKey = "diversify-wallet-layout";
function initialLayout(): Layout {
  try {
    const value = localStorage.getItem(layoutKey);
    return value === "dense" || value === "list" ? value : "cards";
  } catch {
    return "cards";
  }
}
function LayoutPicker({ value, onChange }: { value: Layout; onChange: (v: Layout) => void }) {
  const t = useT();
  return (
    <SegmentedControl
      aria-label={t("wallets.receive.layout")}
      size="default"
      value={value}
      onValueChange={(next) => {
        if (!Object.hasOwn(layouts, next)) return;
        onChange(next as Layout);
        try {
          localStorage.setItem(layoutKey, next);
        } catch {
          /* Browser storage may be disabled. */
        }
      }}
    >
      {(Object.keys(layouts) as Layout[]).map((key) => {
        const Icon = layouts[key];
        const label = t(`wallets.receive.${key}`);
        return (
          <SegmentedControlItem key={key} value={key} title={label} aria-label={label} className="px-2">
            <Icon />
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

/** One kind of wallet on the page: a heading with its count and what it means, then the cards. */
function WalletGroup({
  id,
  title,
  description,
  count,
  action,
  children,
}: {
  id: string;
  title: string;
  description: string;
  count: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = `wallets-group-${id}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="flex items-baseline gap-2 text-base font-semibold">
            <span id={headingId}>{title}</span>
            <span className="text-sm font-normal text-muted-foreground">{count}</span>
          </h3>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 group-data-[layout=cards]/wallets:lg:grid-cols-2 group-data-[layout=dense]/wallets:md:grid-cols-2 group-data-[layout=dense]/wallets:xl:grid-cols-3 group-data-[layout=list]/wallets:gap-2">
        {children}
      </div>
    </section>
  );
}

export default function WalletsPage() {
  const t = useT();
  const wallets = useWallets();
  const strategies = useStrategies();
  const overview = useOverview();
  const book = useAddressBook();
  const closed = useArchivedStrategies();
  const primary = usePrimaryWallets();
  const [sending, setSending] = useState<{ wallet: Wallet; sweep: boolean; mode: SendMode; note?: string } | null>(null);
  const [receiving, setReceiving] = useState<Wallet | null>(null);
  const [converting, setConverting] = useState<Wallet | null>(null);
  const [reclaiming, setReclaiming] = useState<Wallet | null>(null);
  const [attaching, setAttaching] = useState<Wallet | null>(null);
  const [revealing, setRevealing] = useState<Wallet | null>(null);
  const [layout, setLayout] = useState(initialLayout);
  const [showEmpty, setShowEmpty] = useState(false);

  const enabled = overview.data ? ORDERED_CHAIN_KEYS.filter((k) => overview.data.chains.some((c) => c.key === k && c.enabled)) : null;
  const chains = usableChains(enabled, wallets.data ?? []);
  const groups = groupWallets(wallets.data ?? [], strategies.data ?? [], closed.data ?? []);
  const depositLinks = walletDepositLinks(strategies.data ?? []);
  const primaryIds = new Set(primary.data?.primary.map((entry) => entry.walletId));
  // The index-0 wallets older versions created at setup: those that never received anything stay out of the way.
  const empty = useEmptyUnused(groups.unassigned.filter((wallet) => isIndexZero(wallet) && !primaryIds.has(wallet.id) && !depositLinks.has(wallet.id)));
  const unassigned = showEmpty ? groups.unassigned : groups.unassigned.filter((w) => !empty.has(w.id));
  const failed = wallets.isError ? wallets : strategies.isError ? strategies : null;
  // A lane wallet holds its strategy's pot on that chain (and what is owed to its other lanes): the Send dialog says so.
  const laneOf = (wallet: Wallet) => groups.strategies.find((g) => g.wallet.id === wallet.id)?.lanes ?? [];
  const send = (wallet: Wallet) => {
    const lanes = laneOf(wallet);
    const note = lanes.length > 0 ? t("wallets.transfer.lanePotNote", { name: lanes.map((s) => s.name).join(" · ") }) : undefined;
    setSending({ wallet, sweep: false, mode: "single", ...(note ? { note } : {}) });
  };
  // Send all from a wallet no strategy uses is a sweep: it goes to where money is invested, or to a saved address.
  const sendAll = (wallet: Wallet) => setSending({ wallet, sweep: [...groups.free, ...groups.unassigned].some((w) => w.id === wallet.id), mode: "all" });
  /** What the card needs besides the wallet: the same handlers everywhere, the closed strategies of that address. */
  const cardProps = (wallet: Wallet) => ({
    wallet,
    layout,
    archived: strategiesOf(closed.data ?? [], wallet.id),
    onSend: send,
    onSendAll: sendAll,
    onReceive: setReceiving,
    onReveal: setRevealing,
    onConvert: setConverting,
    onReclaim: setReclaiming,
  });

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("nav.wallets")}</PageTitle>
      {failed ? (
        <ErrorPage error={failed.error} onRetry={() => void failed.refetch()} />
      ) : !wallets.data || !strategies.data || overview.isPending ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2 lg:gap-8" role="status" aria-label={t("wallets.page.loading")}>
          <Skeleton className="h-[26rem] rounded-3xl" />
          <Skeleton className="h-[26rem] rounded-3xl" />
        </div>
      ) : (
        <>
          {/* Pending decisions first, as one stack of notice rows. */}
          <div className="flex flex-col gap-2 empty:hidden">
            {wallets.data && <TransferRequests wallets={wallets.data} />}
            <PrimarySuggestions />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2 lg:gap-8">
            <ReceiveCard wallets={wallets.data} strategies={strategies.data} chains={chains} />
            {book.isError ? (
              <ErrorState error={book.error} onRetry={() => void book.refetch()} title={t("wallets.page.destinationsUnavailable")} className="rounded-3xl" />
            ) : book.data ? (
              <SendToCard chains={chains} wallets={wallets.data} book={book.data} />
            ) : (
              <Skeleton className="min-h-[26rem] rounded-3xl" role="status" aria-label={t("wallets.destinations.loading")} />
            )}
          </div>

          <WalletTree
            wallets={showEmpty ? wallets.data : wallets.data.filter((wallet) => !empty.has(wallet.id))}
            depositLinks={depositLinks}
            primary={primary.data?.primary}
            primaryPending={primary.isPending}
          />

          {wallets.data.length > 0 && (
            <section aria-labelledby="wallets-all" data-layout={layout} className="group/wallets flex flex-col gap-6">
              <SectionHead
                id="wallets-all"
                title={
                  <>
                    {t("wallets.page.all")} <span className="font-normal text-muted-foreground">{wallets.data.length}</span>
                  </>
                }
                description={t("wallets.page.allDesc")}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <LayoutPicker value={layout} onChange={setLayout} />{" "}
                    <CreateWalletDialog
                      trigger={
                        <Button variant="outline" size="default">
                          {t("wallets.create.add")}
                        </Button>
                      }
                    />
                  </div>
                }
              />
              {groups.strategies.length > 0 && (
                <WalletGroup
                  id="strategies"
                  title={t("wallets.groups.strategies")}
                  description={t("wallets.groups.strategiesDesc")}
                  count={groups.strategies.length}
                >
                  {groups.strategies.map(({ wallet, strategies: using, lanes }) => (
                    <WalletCard key={wallet.id} {...cardProps(wallet)} strategies={using} lanes={lanes} />
                  ))}
                </WalletGroup>
              )}
              {groups.free.length > 0 && (
                <WalletGroup id="free" title={t("wallets.groups.free")} description={t("wallets.groups.freeDesc")} count={groups.free.length}>
                  {groups.free.map((w) => (
                    <WalletCard key={w.id} {...cardProps(w)} onAttach={setAttaching} />
                  ))}
                </WalletGroup>
              )}
              {groups.unassigned.length > 0 && (
                <WalletGroup
                  id="unassigned"
                  title={t("wallets.groups.unassigned")}
                  description={t("wallets.groups.unassignedDesc")}
                  count={unassigned.length}
                  action={
                    empty.size > 0 && (
                      <Field orientation="horizontal" className="w-auto">
                        <Switch id="wallets-show-empty" checked={showEmpty} onCheckedChange={setShowEmpty} />
                        <FieldLabel htmlFor="wallets-show-empty" className="font-normal">
                          {t.plural("wallets.groups.showEmpty", empty.size)}
                        </FieldLabel>
                      </Field>
                    )
                  }
                >
                  {unassigned.map((w) => (
                    <WalletCard key={w.id} {...cardProps(w)} onAttach={setAttaching} />
                  ))}
                </WalletGroup>
              )}
              {groups.closed.length > 0 && (
                <WalletGroup id="closed" title={t("wallets.groups.closed")} description={t("wallets.groups.closedDesc")} count={groups.closed.length}>
                  {groups.closed.map(({ wallet }) => (
                    <WalletCard key={wallet.id} {...cardProps(wallet)} />
                  ))}
                </WalletGroup>
              )}
              {groups.watch.length > 0 && (
                <WalletGroup id="watch" title={t("wallets.groups.watch")} description={t("wallets.groups.watchDesc")} count={groups.watch.length}>
                  {groups.watch.map((w) => (
                    <WalletCard key={w.id} {...cardProps(w)} />
                  ))}
                </WalletGroup>
              )}
              {groups.vaults.length > 0 && (
                <WalletGroup id="vaults" title={t("wallets.groups.vaults")} description={t("wallets.groups.vaultsDesc")} count={groups.vaults.length}>
                  {groups.vaults.map((w) => (
                    <WalletCard key={w.id} {...cardProps(w)} />
                  ))}
                </WalletGroup>
              )}
            </section>
          )}

          {overview.data && <ContractWalletCard chains={chains} status={overview.data.chains} wallets={wallets.data} />}

          <SecuritySummary />
        </>
      )}
      <WithdrawDialog
        wallet={sending?.wallet ?? null}
        sweep={sending?.sweep}
        initialMode={sending?.mode}
        note={sending?.note}
        onClose={() => setSending(null)}
      />
      <ConvertDialog wallet={converting} onClose={() => setConverting(null)} />
      <ReclaimDialog wallet={reclaiming} onClose={() => setReclaiming(null)} />
      <ReceiveDialog wallet={receiving} strategies={strategies.data ?? []} onClose={() => setReceiving(null)} />
      <AttachDialog wallet={attaching} strategies={strategies.data ?? []} wallets={wallets.data ?? []} onClose={() => setAttaching(null)} />
      <RevealKeyDialog wallet={revealing} onClose={() => setRevealing(null)} />
    </div>
  );
}

/**
 * Chains without a primary wallet (where a closed strategy's money is returned to): the likeliest wallet, offered for the owner to
 * confirm with one click. Never set without it.
 */
function PrimarySuggestions() {
  const t = useT();
  const primary = usePrimaryWallets();
  const set = useSetPrimaryWallet();
  const suggestions = primary.data?.suggestions ?? [];
  if (!suggestions.length) return null;
  return (
    <div className="flex flex-col">
      {suggestions.map((s) => (
        <Notice
          key={s.chain}
          title={t("wallets.page.primarySuggest", { chain: CHAINS[s.chain as ChainKey]?.name ?? s.chain, label: s.label })}
          detail={t("wallets.page.primarySuggestWhy")}
          actions={
            <Button variant="ghost" disabled={set.isPending} onClick={() => set.mutate({ chain: s.chain, walletId: s.walletId })}>
              {t("wallets.card.setPrimary")}
            </Button>
          }
        />
      ))}
    </div>
  );
}
