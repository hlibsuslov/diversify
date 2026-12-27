import type { ReactNode } from "react";
import { HOSTED_CLIENTS, type HostedInvited, type Settings } from "@diversify/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CopyButton } from "@/components/common/copy-button";
import { SecretMade } from "@/components/common/secret-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import type { ApiKeyCreated } from "@/lib/types";
import type { AppChoice } from "./connect-model";
import { GrantForm, type Granted } from "./grant-form";
import { remoteDraft } from "./key-bounds-model";

/** The engine's codes live 10 minutes: what one says about its end also says when it was made, by the engine's clock. */
const CODE_MS = 10 * 60_000;
type Given = { since: string } & ({ kind: "code"; invited: HostedInvited } | { kind: "key"; secret: string });

interface Props {
  open: boolean;
  /** ChatGPT and Claude get a one-time code; "other" gets a key. */
  choice: AppChoice;
  mcpUrl: string | null;
  settings: Settings;
  onClose: () => void;
  onGiven: (name: string, since: string) => void;
}

/** Lets an app on the internet in (ADR 0023): the limits and the password, then what to carry to the app, shown once. */
export function InviteDialog({ open, onClose, ...props }: Props) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {/* Closes only on purpose: a stray click outside would lose the only copy of the code or the key. */}
      <DialogContent className="max-h-[90dvh] scroll-pb-32 overflow-y-auto sm:max-w-lg" onInteractOutside={(e) => e.preventDefault()}>
        {open && <Invite onClose={onClose} {...props} />}
      </DialogContent>
    </Dialog>
  );
}

function Invite({ choice, mcpUrl, settings, onClose, onGiven }: Omit<Props, "open">) {
  const t = useT();
  const qc = useQueryClient();
  // Without a public address there is no page to paste a code on: the app gets a key.
  const app = mcpUrl === null ? undefined : HOSTED_CLIENTS.find((c) => c.id === choice);
  const invite = useMutation({
    meta: { silent: true, answers: "shy" },
    // The variables hold the password and the answer a secret: not kept once the dialog is closed.
    gcTime: 0,
    mutationFn: async ({ password, ...key }: Granted): Promise<Given> => {
      if (app) {
        const invited = await api.post<HostedInvited>("/auth/device/invite", { client: app.id, key, password });
        return { kind: "code", invited, since: new Date(Date.parse(invited.expiresAt) - CODE_MS).toISOString() };
      }
      const { secret, createdAt } = await api.post<ApiKeyCreated>("/api-keys", { ...key, password, remote: true });
      return { kind: "key", secret, since: createdAt };
    },
    onSuccess: (given, granted) => {
      onGiven(granted.name, given.since);
      return qc.invalidateQueries({ queryKey: qk.apiKeys });
    },
  });

  if (invite.data) return <Handover given={invite.data} app={app?.name ?? null} mcpUrl={mcpUrl} onClose={onClose} />;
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
      <SecretMade title={app ? t("settings.hosted.connect", { app }) : t("settings.keys.copyTitle")}>
        {t(code ? "settings.hosted.twoSteps" : "settings.keys.copyDesc")}
      </SecretMade>
      <ol className="flex min-w-0 flex-col gap-5">
        {(code || mcpUrl) && (
          <Handed label={code ? t("settings.hosted.stepAddress", { app: app ?? "" }) : t("settings.hosted.address")}>
            <Copyable id="hosted-url" value={code ? given.invited.mcpUrl : (mcpUrl ?? "")} label={t("settings.hosted.address")} />
          </Handed>
        )}
        <Handed label={code ? t("settings.hosted.stepCode", { app: app ?? "" }) : t("settings.hosted.key")}>
          <Copyable id="hosted-secret" value={code ? given.invited.code : given.secret} label={t(code ? "settings.hosted.code" : "settings.hosted.key")} />
          <p className="text-sm text-muted-foreground">
            {code ? t("settings.hosted.onlyThere", { host: new URL(given.invited.mcpUrl).host }) : t("settings.hosted.keyNote")}
          </p>
        </Handed>
      </ol>
      <DialogFooter>
        <Button size="lg" onClick={onClose}>
          {t("settings.hosted.done")}
        </Button>
      </DialogFooter>
    </>
  );
}

const Handed = ({ label, children }: { label: string; children: ReactNode }) => (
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
