import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import type { Strategy, Wallet } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { LayoutPicker, useCardLayout, type CardLayout } from "@/components/common/layout-picker";
import { PAGE } from "@/components/layout/frame";
import { PageTitle } from "@/components/layout/sub-nav";
import { PrimaryAction } from "@/components/common/primary-action";
import { EmptyPage, ErrorPage } from "@/components/common/states";
import { useBaskets } from "@/hooks/use-baskets";
import { useHistoryNames } from "@/hooks/use-lookups";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSettings } from "@/hooks/use-settings";
import { useArchivedStrategies, useRunNow, useStrategies, useToggleStrategy } from "@/hooks/use-strategies";
import { useVault } from "@/hooks/use-vault";
import { useWallets } from "@/hooks/use-wallets";
import { copyName } from "@/lib/copy-name";
import { formatPct, formatUsd } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { saysStarted, says } from "@/features/live/toast-mood";
import { WithdrawDialog } from "@/features/wallets/withdraw-dialog";
import { ArchivedStrategies } from "./archived-strategies";
import { DeleteStrategyDialog } from "./delete-strategy-dialog";
import { copyStrategyDraft } from "./duplicate";
import { SectionAction } from "./strategies-section";
import { StrategyCard } from "./strategy-card";
import { StrategyDialog, type SheetTab, type SheetTarget } from "./strategy-dialog";
import { deliverySetting, suggestedSetting } from "./suggested-setting";
import { FundDialog } from "./fund-dialog";

/** Cards keep the existing previews for a single strategy and short collections. */
function strategyView(layout: CardLayout, count: number) {
  if (layout === "list") return { variant: "list", columns: "gap-2" } as const;
  if (layout === "dense") return { variant: "dense", columns: "gap-3 md:grid-cols-2 xl:grid-cols-3" } as const;
  if (count === 1) return { variant: "solo", columns: "" } as const;
  if (count <= 4) return { variant: "large", columns: "gap-4 lg:grid-cols-2" } as const;
  return { variant: "compact", columns: "gap-4 md:grid-cols-2" } as const;
}

function StrategyActions({
  layout,
  onLayout,
  count,
  loading,
  onCreate,
}: {
  layout: CardLayout;
  onLayout: (value: CardLayout) => void;
  count: number;
  loading: boolean;
  onCreate: () => void;
}) {
  const t = useT();
  // Keep the section navigation centered even when the two actions need their own lines.
  const wide = useMediaQuery("(min-width: 64rem)");
  const picker = count > 0 && <LayoutPicker label={t("strategies.cards.layout")} value={layout} onChange={onLayout} />;
  return (
    <>
      <SectionAction>
        {wide && picker}
        <PrimaryAction onClick={onCreate} disabled={loading}>
          {t("home.brief.newStrategy")}
        </PrimaryAction>
      </SectionAction>
      {!wide && picker && (
        <div className="flex items-center justify-between gap-2 -mb-3 md:-mb-4">
          <h2 className="text-base font-semibold">
            {t("home.brief.all")} <span className="ml-1 text-sm font-normal text-muted-foreground">{count}</span>
          </h2>
          {picker}
        </div>
      )}
    </>
  );
}

export default function StrategyListPage() {
  const t = useT();
  const rich = useRich();
  const strategies = useStrategies();
  const archived = useArchivedStrategies();
  const wallets = useWallets();
  const names = useHistoryNames();
  const baskets = useBaskets();
  const settings = useSettings();
  const vault = useVault();
  const toggle = useToggleStrategy();
  const runNow = useRunNow();
  const [target, setTarget] = useState<SheetTarget | null>(null);
  const [deleting, setDeleting] = useState<Strategy | null>(null);
  const [spending, setSpending] = useState<Strategy | null>(null);
  const [funding, setFunding] = useState<Strategy | null>(null);
  const [sweeping, setSweeping] = useState<Wallet | null>(null);
  const [params, setParams] = useSearchParams();

  // ?new=1 opens an empty editor (used by links from other places); with &wallet=<id> it starts on that wallet's address.
  useEffect(() => {
    if (params.get("new") !== "1" || !wallets.data) return;
    const walletId = params.get("wallet");
    setTarget(walletId && wallets.data.some((w) => w.id === walletId) ? { seed: { addressMode: "existing", walletId } } : {});
    setParams({}, { replace: true });
  }, [params, wallets.data, setParams]);

  // ?edit=<id> opens a strategy; with &set=<setting>&value=<n> its settings, on that field with the suggestion filled in, unsaved;
  // with &deliver=<chain> on the address it sends to there.
  useEffect(() => {
    const id = params.get("edit");
    if (!id || !strategies.data || !wallets.data || !baskets.data) return;
    const strategy = strategies.data.find((s) => s.id === id);
    const suggested = strategy && (suggestedSetting(params, strategy) ?? deliverySetting(params));
    if (strategy) setTarget({ strategy, ...(suggested && { suggested }) });
    setParams({}, { replace: true });
  }, [params, strategies.data, wallets.data, baskets.data, setParams]);

  const overbooked = useMemo(() => {
    const totals = new Map<string, number>();
    for (const o of (strategies.data ?? []).flatMap((s) => s.overAllocated ?? []))
      totals.set(o.walletId, Math.max(totals.get(o.walletId) ?? 0, o.percentBps / 100));
    return [...totals];
  }, [strategies.data]);

  const loading = strategies.isPending || wallets.isPending || baskets.isPending;
  const error = strategies.error ?? wallets.error ?? baskets.error;
  // Without any wallet a strategy can still start on a new address, as long as a recovery phrase exists.
  const noWallets = wallets.data?.length === 0 && !vault.data?.hasSeed;
  const live = settings.data?.tradingMode === "live";
  const list = strategies.data ?? [];
  // The editor has no Radix trigger, so remember what opened it and give focus back when it closes.
  const opener = useRef<HTMLElement | null>(null);
  const show = (next: SheetTarget) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTarget(next);
  };
  const hide = () => {
    setTarget(null);
    const el = opener.current;
    if (el) requestAnimationFrame(() => el.isConnected && el.focus());
  };
  const open = (strategy: Strategy, tab?: SheetTab) => show({ strategy, ...(tab && { tab }) });
  const duplicate = (of: Strategy) => {
    const taken = [...list, ...(archived.data ?? [])].map((s) => s.name);
    const name = copyName(of.name, taken, (n) => ` ${n === 1 ? t("common.copySuffix") : t("common.copySuffixN", { n })}`, 80);
    show({ copy: { of, draft: copyStrategyDraft(of, name) } });
  };
  const toggleStrategy = (strategy: Strategy, enabled: boolean) =>
    toggle.mutate(
      { id: strategy.id, enabled },
      {
        onSuccess: () =>
          toast.success(t(enabled ? "strategies.list.started" : "strategies.list.pausedToast", { name: strategy.name }), enabled ? says("resume") : undefined),
      },
    );
  const walletLabel = (id: string) => wallets.data?.find((w) => w.id === id)?.label ?? t("strategies.list.unknownWallet");
  /** A closed strategy's address may be another's now. */
  const closedWalletLabel = (id: string) => {
    const use = wallets.data?.find((w) => w.id === id)?.use;
    const label = { wallet: names.data?.wallets.find((w) => w.id === id)?.label ?? walletLabel(id) };
    if (use && use.strategies.length > 0) return t("strategies.archive.addressNow", { ...label, names: use.strategies.map((s) => s.name).join(", ") });
    return use?.state === "free" ? t("strategies.archive.addressFree", label) : label.wallet;
  };
  // The wallet a deleted strategy leaves without any strategy: shared wallets stay invested by the others.
  const leftAlone =
    deleting && !list.some((o) => o.id !== deleting.id && o.walletId === deleting.walletId) ? wallets.data?.find((w) => w.id === deleting.walletId) : undefined;
  const [layout, setLayout] = useCardLayout("strategy");
  const view = strategyView(layout, list.length);

  const empty = !loading && !error && (noWallets || list.length === 0);

  return (
    <div className={PAGE.wide}>
      <PageTitle>{t("nav.strategies")}</PageTitle>
      {!empty && <StrategyActions count={list.length} loading={loading} layout={layout} onLayout={setLayout} onCreate={() => show({})} />}
      {overbooked.length > 0 && wallets.data && (
        <Alert variant="warning" icon={<TriangleAlertIcon />}>
          <AlertTitle>{t("strategies.list.overbookedTitle")}</AlertTitle>
          <AlertDescription>
            {overbooked.map(([id, total]) => (
              <span key={id} className="block">
                {rich("strategies.list.overbookedLine", {
                  wallet: <strong>{wallets.data.find((w) => w.id === id)?.label ?? t("strategies.list.walletFallback")}</strong>,
                  pct: formatPct(total, { digits: 1 }),
                })}
              </span>
            ))}
          </AlertDescription>
        </Alert>
      )}
      {loading ? (
        <div className="grid gap-4 md:grid-cols-2" role="status" aria-label={t("home.brief.loading")}>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-44" />
          ))}
        </div>
      ) : error ? (
        <ErrorPage
          error={error}
          onRetry={() => {
            void strategies.refetch();
            void wallets.refetch();
            void baskets.refetch();
          }}
        />
      ) : empty ? (
        <EmptyStrategies noWallets={noWallets} onCreate={() => show({})} />
      ) : (
        <div data-layout={layout} className={cn("grid grid-cols-[minmax(0,1fr)]", view.columns)}>
          {list.map((s) => (
            <StrategyCard
              key={s.id}
              strategy={s}
              variant={view.variant}
              wallet={wallets.data?.find((w) => w.id === s.walletId)}
              sharedWith={list.filter((o) => o.id !== s.id && o.walletId === s.walletId).length}
              baskets={baskets.data ?? []}
              walletLabel={walletLabel(s.walletId)}
              onOpen={open}
              onToggle={toggleStrategy}
              onRunNow={setSpending}
              onFund={setFunding}
              onDelete={setDeleting}
              onDuplicate={duplicate}
            />
          ))}
        </div>
      )}
      {!loading && !error && <ArchivedStrategies walletLabel={closedWalletLabel} onDuplicate={duplicate} />}
      <StrategyDialog
        target={target}
        wallets={wallets.data ?? []}
        baskets={baskets.data ?? []}
        strategies={list}
        onClose={hide}
        onRunNow={setSpending}
        onFund={setFunding}
        onToggle={toggleStrategy}
      />
      <FundDialog strategy={funding} live={live} onClose={() => setFunding(null)} />
      <DeleteStrategyDialog key={deleting?.id ?? ""} strategy={deleting} wallet={leftAlone} onClose={() => setDeleting(null)} onSweep={setSweeping} />
      <WithdrawDialog wallet={sweeping} sweep onClose={() => setSweeping(null)} />
      <ConfirmDialog
        open={spending !== null}
        onOpenChange={(o) => !o && setSpending(null)}
        title={t("strategies.list.spendTitle")}
        description={t(live ? "strategies.list.spendLive" : "strategies.list.spendPaper", { amount: formatUsd(spending?.state.potUsd ?? 0) })}
        confirmLabel={t("strategies.status.spendNow")}
        variant={live ? "destructive" : "default"}
        pending={runNow.isPending}
        onConfirm={async () => {
          if (!spending) return;
          await runNow.mutateAsync(spending.id);
          saysStarted(spending.id, t("strategies.list.batchStarted"));
        }}
      />
    </div>
  );
}

function EmptyStrategies({ noWallets, onCreate }: { noWallets: boolean; onCreate: () => void }) {
  const t = useT();
  if (noWallets)
    return (
      <EmptyPage
        title={t("strategies.list.addWalletFirst")}
        description={t("strategies.list.needsWallet")}
        action={
          <Button asChild>
            <Link to="/wallets">{t("strategies.list.goToWallets")}</Link>
          </Button>
        }
      />
    );
  return (
    <EmptyPage
      title={t("home.brief.none")}
      description={t("strategies.list.emptyDesc")}
      action={
        <Button onClick={onCreate}>
          <PlusIcon data-icon="inline-start" />
          {t("home.brief.newStrategy")}
        </Button>
      }
    />
  );
}
