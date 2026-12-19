import { useId, useState, type ReactNode } from "react";
import { KeyRoundIcon, RefreshCwIcon, ServerIcon, Trash2Icon, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { CHAINS, JUPITER_MIN_INTERVAL_MS, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { useOverview } from "@/hooks/use-overview";
import { useProviders, useSaveProviders, type ProviderItem } from "@/hooks/use-providers";
import { chainName } from "@/lib/chains";
import { formatDecimal, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { chainOf, maskRpcUrl, saveBody } from "./connections-model";
import { describeProvider, describeUnlocks, type ProviderText } from "./connections-text";
import { KeyEditorDialog } from "./key-editor-dialog";
import { RpcEditorDialog } from "./rpc-editor-dialog";
import { HelpLink } from "@/features/help/help-link";
import type { HelpTopicId } from "@/features/help/help-topics";
import { SettingsGroup, SettingsSection } from "./settings-section";

type Layout = "page" | "step";

const SOURCE_BADGE = { env: "info", panel: "success", default: "neutral", none: "outline" } as const;

/** Where a value comes from, in words; a required item with nothing set is a warning. */
function SourceBadge({ item }: { item: ProviderItem }) {
  const t = useT();
  return (
    <Badge variant={item.source === "none" && item.required ? "warning" : SOURCE_BADGE[item.source]}>{t(`settings.connections.source.${item.source}`)}</Badge>
  );
}

/**
 * RPC endpoints and service keys: what each is for, where its value comes from and a safe trace of it (a host, a masked
 * key). Changing one happens in a dialog (RpcEditorDialog, KeyEditorDialog); the list itself never holds a secret.
 * Used on Settings › Connections and as an optional step of the first-run setup.
 */
export function ConnectionsPanel({ layout }: { layout: Layout }) {
  const t = useT();
  const providers = useProviders();
  const view = providers.data;

  if (providers.isPending) return <Skeleton className="h-64 w-full rounded-2xl" role="status" aria-label={t("settings.connections.loading")} />;
  if (providers.isError || !view) return <ErrorState error={providers.error} onRetry={() => void providers.refetch()} />;

  const rpc = view.items.filter((i) => i.kind === "rpc");
  const keys = view.items.filter((i) => i.kind === "key");
  return (
    <div className={cn("flex flex-col", layout === "page" ? "gap-8 xl:gap-10" : "gap-5")}>
      {view.restartRequired && <Notice role="alert" tone="warning" icon={RefreshCwIcon} title={t("settings.connections.restartTitle")} />}
      {rpc.length > 0 && (
        <Group layout={layout} icon={ServerIcon} title={t("settings.connections.rpcTitle")} help="rpc">
          {rpc.map((item) => (
            <RpcRow key={item.id} item={item} />
          ))}
        </Group>
      )}
      {keys.length > 0 && (
        <Group layout={layout} icon={KeyRoundIcon} title={t("settings.connections.keysTitle")} help="service-keys">
          {keys.map((item) => (
            <KeyRow key={item.id} item={item} />
          ))}
        </Group>
      )}
    </div>
  );
}

/** A titled list of rows: a Settings section on the settings page, a plain heading above the list inside the setup flow. */
function Group({ layout, icon, title, help, children }: { layout: Layout; icon: LucideIcon; title: string; help: HelpTopicId; children: ReactNode }) {
  const headingId = useId();
  if (layout === "page")
    return (
      <SettingsSection icon={icon} title={title} action={<HelpLink topic={help} />}>
        <SettingsGroup list>{children}</SettingsGroup>
      </SettingsSection>
    );
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className="text-base font-semibold tracking-tight">
          {title}
        </h2>
        <HelpLink topic={help} />
      </div>
      <SettingsGroup list>{children}</SettingsGroup>
    </section>
  );
}

/** One row: what it is and where its value comes from on the left, its actions on the right. `id` is the deep-link target. */
function Row({ item, title, children, actions }: { item: ProviderItem; title: ReactNode; children?: ReactNode; actions: ReactNode }) {
  return (
    <li id={`provider-${item.id}`} className="flex scroll-mt-32 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3.5 sm:px-5">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
          {title}
          <SourceBadge item={item} />
        </div>
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </li>
  );
}

/** The first endpoint of a list (masked) and how many backups follow it. */
export function EndpointSummary({ values }: { values: string[] }) {
  const t = useT();
  const [first, ...rest] = values;
  if (!first) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
      <span className="font-mono [overflow-wrap:anywhere]">{maskRpcUrl(first)}</span>
      {rest.length > 0 && <span>{t.plural("settings.connections.backups", rest.length)}</span>}
    </p>
  );
}

/** The chain's own report of its endpoint: whether it answered at the last check, and when. Nothing when it was never checked. */
function ChainHealth({ chain }: { chain: ChainKey }) {
  const t = useT();
  const status = useOverview().data?.chains.find((c) => c.key === chain);
  if (!status?.lastCheckedAt) return null;
  const time = timeAgo(status.lastCheckedAt);
  return (
    <p className={cn("text-sm", status.healthy ? "text-muted-foreground" : "text-destructive")}>
      {t(status.healthy ? "settings.connections.health.ok" : "settings.connections.health.failed", { time })}
    </p>
  );
}

function RpcRow({ item }: { item: ProviderItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const text = describeProvider(item, t);
  const chain = chainOf(item.id);
  const known = chain !== null && Object.hasOwn(CHAINS, chain);
  const action = item.source === "none" ? t("settings.connections.setUp") : t("settings.connections.change");
  return (
    <Row
      item={item}
      title={
        <span className="flex items-center gap-2.5">
          {known && <ChainIcon chain={chain} size={22} />}
          {text.label}
        </span>
      }
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            aria-label={t("settings.connections.rowAction", { action, name: text.label })}
            onClick={() => setOpen(true)}
          >
            {action}
          </Button>
          <RpcEditorDialog item={item} text={text} open={open} onOpenChange={setOpen} />
        </>
      }
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <EndpointSummary values={item.values} />
        {known && <ChainHealth chain={chain} />}
      </div>
      {chain === "solana" && (item.source === "default" || item.source === "none") && <Hint>{t("settings.connections.items.rpc.speedSolana")}</Hint>}
    </Row>
  );
}

/** Why a connection makes buys faster, in one quiet line. */
function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}

/** Jupiter's request spacing with and without a key (the engine's own pacing, JUPITER_MIN_INTERVAL_MS); a buy needs a quote and a swap build. */
function JupiterPace({ keyed }: { keyed: boolean }) {
  const t = useT();
  const s = (ms: number) => formatDecimal(ms / 1000, 1);
  const vars = { keyless: s(JUPITER_MIN_INTERVAL_MS.keyless), keyed: s(JUPITER_MIN_INTERVAL_MS.keyed), perBuy: s(2 * JUPITER_MIN_INTERVAL_MS.keyless) };
  return <Hint>{t(keyed ? "settings.connections.items.jupiter.speedKeyed" : "settings.connections.items.jupiter.speedKeyless", vars)}</Hint>;
}

function KeyRow({ item }: { item: ProviderItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const text = describeProvider(item, t);
  const action =
    item.source === "env" ? t("settings.connections.details") : item.source === "none" ? t("settings.connections.setUp") : t("settings.connections.replace");
  return (
    <Row
      item={item}
      title={text.label}
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            aria-label={t("settings.connections.rowAction", { action, name: text.label })}
            onClick={() => setOpen(true)}
          >
            {action}
          </Button>
          {item.source === "panel" && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="text-muted-foreground hover:text-destructive"
              aria-label={t("settings.connections.removeName", { name: text.label })}
              onClick={() => setRemoving(true)}
            >
              <Trash2Icon />
            </Button>
          )}
          <KeyEditorDialog item={item} text={text} open={open} onOpenChange={setOpen} />
          <RemoveKeyDialog item={item} text={text} open={removing} onOpenChange={setRemoving} />
        </>
      }
    >
      <p className="text-sm text-muted-foreground">{item.values[0] ? <span className="font-mono">{item.values[0]}</span> : text.purpose}</p>
      {item.id === "jupiter" && <JupiterPace keyed={item.source !== "none"} />}
      <Unlocks item={item} />
    </Row>
  );
}

/** What the key serves, in one muted line: its role, then the chains it matters on. */
function Unlocks({ item }: { item: ProviderItem }) {
  const t = useT();
  const unlocks = describeUnlocks(item, t);
  if (!unlocks) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {unlocks.role && <span>{unlocks.role}</span>}
      {unlocks.chains.map((chain) => (
        <span key={chain} className="inline-flex items-center gap-1">
          <ChainIcon chain={chain} size={14} />
          {chainName(chain)}
        </span>
      ))}
    </p>
  );
}

/** Removing a saved key: names it and says what changes without it, then waits for the server before closing. */
function RemoveKeyDialog({ item, text, open, onOpenChange }: { item: ProviderItem; text: ProviderText; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const save = useSaveProviders();
  async function remove() {
    try {
      await save.mutateAsync(saveBody(item.id, null));
      toast.success(t("settings.connections.removed"));
    } catch (e) {
      toast.error(t("settings.form.notSaved"), { description: e instanceof Error ? e.message : String(e) });
      throw e;
    } finally {
      save.reset();
    }
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.connections.removeTitle", { name: text.label })}
      description={text.removed ?? undefined}
      confirmLabel={t("settings.connections.remove")}
      variant="warning"
      pending={save.isPending}
      onConfirm={remove}
    />
  );
}
