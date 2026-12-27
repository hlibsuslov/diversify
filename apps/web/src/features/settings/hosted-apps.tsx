import { useState, type ReactNode } from "react";
import { type HostedClientId, HOSTED_CLIENTS, type HostedInvited, type PublicDoor, type Settings } from "@diversify/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRightIcon, GlobeIcon, KeyRoundIcon } from "lucide-react";
import { CopyButton } from "@/components/common/copy-button";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { HelpLink } from "@/features/help/help-link";
import { useSettings } from "@/hooks/use-settings";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import type { ApiKeyCreated } from "@/lib/types";
import { GrantForm, type Granted } from "./grant-form";
import { remoteDraft } from "./key-bounds-model";
import { SettingsPanel, SettingsSection } from "./settings-section";

type Choice = HostedClientId | "other";
type Given = { kind: "code"; invited: HostedInvited } | { kind: "key"; secret: string };
const ICONS: Record<HostedClientId, string> = { chatgpt: "/services/chatgpt.png", claude: "/services/claude.png" };

/**
 * AI apps that run on their vendor's computers (ADR 0023). ChatGPT and Claude get a code to paste on the page they open; any other one
 * gets a key. Without a public name only the key is left, which the tunnel to ChatGPT uses.
 */
export function HostedApps() {
  const t = useT();
  const door = useQuery({ queryKey: qk.publicDoor, queryFn: () => api.get<PublicDoor>("/auth/device/door") });
  const settings = useSettings().data;
  const [choice, setChoice] = useState<Choice | null>(null);
  const mcpUrl = door.data?.mcpUrl ?? null;

  return (
    <SettingsSection
      id="hosted"
      icon={GlobeIcon}
      title={t("settings.hosted.title")}
      description={t("settings.hosted.desc")}
      action={<HelpLink topic="hosted-apps" label="help.learnMore" />}
    >
      {door.isPending || !settings ? (
        <Skeleton className="h-20 w-full rounded-2xl" role="status" aria-label={t("settings.hosted.loading")} />
      ) : door.isError ? (
        <ErrorState error={door.error} onRetry={() => void door.refetch()} className="rounded-2xl" />
      ) : (
        <SettingsPanel>
          {!mcpUrl && <Notice icon={GlobeIcon} title={t("settings.hosted.noAddress")} />}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12.5rem),1fr))] gap-3">
            {mcpUrl &&
              HOSTED_CLIENTS.map((c) => (
                <Tile
                  key={c.id}
                  icon={<img src={ICONS[c.id]} alt="" className="size-5 rounded" />}
                  name={c.name}
                  how={t("settings.hosted.tileCode")}
                  onClick={() => setChoice(c.id)}
                />
              ))}
            <Tile
              icon={<KeyRoundIcon className="size-[1.125rem] text-link" aria-hidden="true" />}
              name={t(mcpUrl ? "settings.hosted.other" : "settings.hosted.makeKey")}
              how={mcpUrl ? t("settings.hosted.tileKey") : undefined}
              onClick={() => setChoice("other")}
            />
          </div>
        </SettingsPanel>
      )}
      <Dialog open={choice !== null && settings !== undefined} onOpenChange={(open) => !open && setChoice(null)}>
        {/* Closes only on purpose: a stray click outside would lose the only copy of the code or the key. */}
        <DialogContent className="max-h-[90dvh] scroll-pb-32 overflow-y-auto sm:max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
          {choice && settings && <Invite key={choice} choice={choice} mcpUrl={mcpUrl} settings={settings} onClose={() => setChoice(null)} />}
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}

/** One app as a tile: its mark, its name and what the owner will carry to it (a one-time code, or an address and a key). */
function Tile({ icon, name, how, onClick }: { icon: ReactNode; name: string; how?: string | undefined; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-16 min-w-0 items-center gap-3 rounded-xl border border-border bg-input/20 px-3.5 py-2.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-card ring-1 ring-foreground/10" aria-hidden="true">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{name}</span>
        {how && <span className="text-xs text-muted-foreground">{how}</span>}
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

function Invite({ choice, mcpUrl, settings, onClose }: { choice: Choice; mcpUrl: string | null; settings: Settings; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const app = HOSTED_CLIENTS.find((c) => c.id === choice);
  const invite = useMutation({
    meta: { silent: true },
    // The variables hold the password and the answer a secret: not kept once the dialog is closed.
    gcTime: 0,
    mutationFn: async ({ password, ...key }: Granted): Promise<Given> => {
      if (choice !== "other") return { kind: "code", invited: await api.post<HostedInvited>("/auth/device/invite", { client: choice, key, password }) };
      const { secret } = await api.post<ApiKeyCreated>("/api-keys", { ...key, password, remote: true });
      return { kind: "key", secret };
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.apiKeys }),
  });
  // The app takes its key some time after the code is shown.
  const close = () => {
    void qc.invalidateQueries({ queryKey: qk.apiKeys });
    onClose();
  };

  if (invite.data) return <Handover given={invite.data} app={app?.name ?? null} mcpUrl={mcpUrl} onClose={close} />;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{app ? t("settings.hosted.connect", { app: app.name }) : t("settings.hosted.keyTitle")}</DialogTitle>
        <DialogDescription>{t("settings.hosted.anywhere")}</DialogDescription>
      </DialogHeader>
      <GrantForm
        id="hosted"
        remote
        start={{ name: app?.name ?? "", scope: "full", bounds: remoteDraft(settings) }}
        settings={settings}
        error={invite.error}
        pending={invite.isPending}
        action={t(app ? "settings.hosted.getCode" : "settings.keys.create")}
        onSubmit={invite.mutate}
        onEdit={invite.reset}
        onClose={onClose}
      />
    </>
  );
}

/** What the owner takes to the app, shown once. */
function Handover({ given, app, mcpUrl, onClose }: { given: Given; app: string | null; mcpUrl: string | null; onClose: () => void }) {
  const t = useT();
  const code = given.kind === "code";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{app ? t("settings.hosted.connect", { app }) : t("settings.keys.copyTitle")}</DialogTitle>
        <DialogDescription>{t(code ? "settings.hosted.twoSteps" : "settings.keys.copyDesc")}</DialogDescription>
      </DialogHeader>
      <ol className="flex min-w-0 flex-col gap-5">
        {(code || mcpUrl) && (
          <Step label={code ? t("settings.hosted.stepAddress", { app: app! }) : t("settings.hosted.address")}>
            <Copyable id="hosted-url" value={code ? given.invited.mcpUrl : mcpUrl!} label={t("settings.hosted.address")} />
          </Step>
        )}
        <Step label={code ? t("settings.hosted.stepCode", { app: app! }) : t("settings.hosted.key")}>
          <Copyable id="hosted-secret" value={code ? given.invited.code : given.secret} label={t(code ? "settings.hosted.code" : "settings.hosted.key")} />
          <p className="text-sm text-muted-foreground">
            {code ? t("settings.hosted.onlyThere", { host: new URL(given.invited.mcpUrl).host }) : t("settings.hosted.keyNote")}
          </p>
        </Step>
      </ol>
      <DialogFooter>
        <Button size="lg" onClick={onClose}>
          {t("settings.hosted.done")}
        </Button>
      </DialogFooter>
    </>
  );
}

const Step = ({ label, children }: { label: string; children: ReactNode }) => (
  <li className="flex min-w-0 flex-col gap-2">
    <span className="text-sm font-medium">{label}</span>
    {children}
  </li>
);

function Copyable({ id, value, label }: { id: string; value: string; label: string }) {
  const t = useT();
  return (
    <div className="flex items-center gap-1 rounded-md border bg-muted px-3 py-2">
      <input
        id={id}
        readOnly
        value={value}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        onFocus={(e) => e.currentTarget.select()}
        className="min-w-0 flex-1 bg-transparent font-mono text-sm outline-none"
      />
      <CopyButton value={value} label={`${t("common.copy")}: ${label}`} />
    </div>
  );
}
