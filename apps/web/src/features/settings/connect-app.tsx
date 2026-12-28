import { NetworkIcon, GlobeIcon, WaypointsIcon } from "lucide-react";
import { useState } from "react";
import { type ConnectInfo, DOOR_WAYS, type DoorWay, doorLines, HOSTED_CLIENTS, type PublicDoor, publicHost } from "@diversify/shared";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useSettings } from "@/hooks/use-settings";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { qk } from "@/lib/query-keys";
import type { ApiKey } from "@/lib/types";
import { InviteDialog } from "./app-invite";
import { appSteps, connectedKey, type GuideState } from "./connect-model";
import { Announce, Choices, Connected, focusStep, NothingHappens, PasteBlock, Waiting } from "./connect-parts";
import { DOCS, DocsLink } from "./route-fields";
import { SettingsPanel } from "./settings-section";
import { Step } from "./step";

const LOOK_MS = 2_500;
/** The engine restarts with the new settings: a slower look. */
const DOOR_MS = 5_000;
const APP_TROUBLES = ["address", "code", "silent"] as const;

interface Props {
  state: GuideState;
  set: (patch: Partial<GuideState>) => void;
  info: ConnectInfo;
}

/** The guide for an app that runs on its maker's computers: a public address, the code or key, then the first call. */
export function AppGuide({ state, set, info }: Props) {
  const t = useT();
  const settings = useSettings().data;
  const [inviting, setInviting] = useState(false);
  const approved = state.key !== "";
  const app = HOSTED_CLIENTS.find((c) => c.id === state.app);
  const name = app?.name ?? t("settings.guide.otherApp");
  // OpenAI's tunnel is ChatGPT's own.
  const ways: readonly DoorWay[] = state.app === "chatgpt" ? DOOR_WAYS : DOOR_WAYS.filter((w) => w !== "tunnel");
  const way: DoorWay = ways.includes(state.door) ? state.door : "funnel";

  const door = useQuery({
    queryKey: qk.publicDoor,
    queryFn: () => api.get<PublicDoor>("/auth/device/door"),
    refetchInterval: (q) => (q.state.data?.mcpUrl === null && way !== "tunnel" && !approved ? DOOR_MS : false),
  });
  const keys = useQuery({
    queryKey: qk.apiKeys,
    queryFn: () => api.get<ApiKey[]>("/api-keys"),
    refetchInterval: (q) => (approved && !connectedKey(q.state.data ?? [], state.key, state.since) ? LOOK_MS : false),
  });
  const connected = approved && connectedKey(keys.data ?? [], state.key, state.since) !== null;

  // A failed look while the engine restarts keeps what was known.
  if (door.data === undefined || !settings)
    return (
      <SettingsPanel>
        {door.isError ? (
          <ErrorState error={door.error} onRetry={() => void door.refetch()} />
        ) : (
          <Skeleton className="h-24 w-full rounded-xl" role="status" aria-label={t("settings.hosted.loading")} />
        )}
      </SettingsPanel>
    );

  const mcpUrl = door.data.mcpUrl;
  const tunnel = mcpUrl === null && way === "tunnel";
  const steps = appSteps({ door: mcpUrl !== null ? "open" : tunnel ? "unseen" : "closed", approved, connected });
  const byKey = state.app === "other" || tunnel;
  const canGive = mcpUrl !== null || tunnel;
  const startOver = () => {
    set({ key: "", since: "" });
    focusStep();
  };
  const trouble = (
    <NothingHappens
      items={APP_TROUBLES.map((id) => ({ sign: t(`settings.guide.appTrouble.${id}.sign`), answer: t(`settings.guide.appTrouble.${id}.answer`) }))}
    />
  );
  const titles = {
    door: t("settings.guide.step.door"),
    code: t(byKey ? "settings.guide.step.key" : "settings.guide.step.code", { app: name }),
    try: t("settings.guide.step.try"),
  };

  return (
    <SettingsPanel>
      <Announce text={connected ? t("settings.guide.connected", { client: state.key }) : approved ? t("settings.guide.waitingCall", { client: name }) : ""} />
      {connected && (
        <Connected
          name={name}
          action={
            <Button variant="outline" onClick={startOver}>
              {t("settings.guide.again")}
            </Button>
          }
        />
      )}
      <ol className="flex flex-col divide-y divide-border/70">
        {steps.map(({ id, state: at }, i) => (
          <Step key={id} n={i + 1} state={at} title={titles[id as keyof typeof titles]}>
            {id === "door" && <DoorSetup state={state} set={set} info={info} way={way} ways={ways} />}
            {id === "code" &&
              (canGive ? (
                <>
                  <p className="text-sm text-muted-foreground">{t(byKey ? "settings.guide.keyHint" : "settings.guide.codeHint", { app: name })}</p>
                  <Button size="lg" variant={approved ? "outline" : "default"} className="self-start" onClick={() => setInviting(true)}>
                    {t(byKey ? "settings.guide.makeKey" : "settings.hosted.getCode")}
                  </Button>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t("settings.guide.codeLater")}</p>
              ))}
            {id === "try" && (
              <>
                <p className="text-sm text-muted-foreground">{t("settings.guide.tryHint", { client: name })}</p>
                <PasteBlock
                  line={{ text: t("settings.guide.prompt"), file: null }}
                  caption={t("settings.guide.promptCaption")}
                  label={t("settings.guide.promptLabel")}
                />
                {approved && !connected && (
                  <>
                    {keys.isError ? (
                      <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
                    ) : (
                      <Waiting>{t("settings.guide.waitingCall", { client: name })}</Waiting>
                    )}
                    {trouble}
                    <Button variant="link" size="sm" className="self-start px-0" onClick={startOver}>
                      {t("settings.guide.startOver")}
                    </Button>
                  </>
                )}
              </>
            )}
          </Step>
        ))}
      </ol>
      <InviteDialog
        open={inviting}
        choice={byKey ? "other" : state.app}
        mcpUrl={mcpUrl}
        settings={settings}
        onClose={() => setInviting(false)}
        onGiven={(key, since) => set({ key, since })}
      />
    </SettingsPanel>
  );
}

/** Nothing to reach yet: choose how to open the MCP door, and take the lines to the server (docs/HOSTED_APPS.md). */
function DoorSetup({ state, set, info, way, ways }: Props & { way: DoorWay; ways: readonly DoorWay[] }) {
  const t = useT();
  const host = publicHost(state.host);
  const ready = way === "tunnel" || host !== null;
  const lines = ready ? doorLines(way, host ?? "", info) : null;
  const bad = state.host !== "" && host === null;
  return (
    <>
      <Choices
        label={t("settings.guide.doorWay")}
        value={way}
        onChange={(door) => set({ door })}
        options={ways.map((w) => ({
          value: w,
          icon: w === "tunnel" ? NetworkIcon : w === "funnel" ? WaypointsIcon : GlobeIcon,
          label: t(`settings.guide.way.${w}.name`),
          hint: t(`settings.guide.way.${w}.hint`),
        }))}
      />
      {way !== "tunnel" && (
        <Field data-invalid={bad || undefined}>
          <FieldLabel htmlFor="guide-host">{t("settings.guide.host")}</FieldLabel>
          <Input
            id="guide-host"
            size="lg"
            value={state.host}
            placeholder={way === "funnel" ? "diversify-mcp.tailnet.ts.net" : "mcp.example.com"}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore
            onChange={(e) => set({ host: e.target.value.trim() })}
            aria-invalid={bad || undefined}
            className="font-mono"
          />
          {bad && <FieldError>{t("settings.guide.hostBad")}</FieldError>}
        </Field>
      )}
      {lines ? (
        <>
          <p className="text-sm text-muted-foreground">{t("settings.guide.doorRun")}</p>
          <PasteBlock line={lines.env} label={t("settings.guide.envLabel")} />
          {way !== "domain" && (
            <p className="text-sm text-muted-foreground">{t(way === "funnel" ? "settings.guide.funnelNote" : "settings.guide.tunnelNote")}</p>
          )}
          <p className="text-sm text-muted-foreground">{t("settings.guide.doorRestarts")}</p>
          <PasteBlock line={lines.start} label={t("settings.guide.startLabel")} />
          {way !== "tunnel" && <Waiting mood="connect">{t("settings.guide.doorWaiting", { address: lines.mcpUrl ?? "" })}</Waiting>}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t("settings.guide.needHost")}</p>
      )}
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {way === "funnel" && <DocsLink href="https://login.tailscale.com/admin/dns">Tailscale</DocsLink>}
        {way === "tunnel" && <DocsLink href="https://platform.openai.com">platform.openai.com</DocsLink>}
        <DocsLink href={`${DOCS}HOSTED_APPS.md`}>{t("settings.guide.doorDocs")}</DocsLink>
      </p>
    </>
  );
}
