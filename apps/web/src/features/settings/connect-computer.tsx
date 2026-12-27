import { connectLines, type ConnectInfo, type ConnectLines, httpsAddress, MCP_CLIENT_FILES, MCP_CLIENT_NAMES, profileFor } from "@diversify/shared";
import { KeyRoundIcon } from "lucide-react";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Notice } from "@/components/common/notice";
import { ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import { chooseVia, computerSteps, type GuideState, type GuideStep, guideRoute, parseAsker, type StepId, troubles, type Via } from "./connect-model";
import { Announce, Connected, focusStep, NothingHappens, PasteBlock, Waiting } from "./connect-parts";
import { useLineWatch } from "./connect-watch";
import { DeviceCodeForm, type useDeviceCode } from "./device-code";
import { RouteFields } from "./route-fields";
import { SettingsPanel } from "./settings-section";
import { Step } from "./step";

interface Props {
  state: GuideState;
  set: (patch: Partial<GuideState>) => void;
  info: ConnectInfo;
  device: ReturnType<typeof useDeviceCode>;
}

/** The guide for a client on another computer, or on the server itself: ask, approve, add, try. */
export function ComputerGuide({ state, set, info, device }: Props) {
  const t = useT();
  const here = state.where === "server";
  const origin = window.location.origin;
  const address = httpsAddress(origin, info);
  const via = chooseVia(state.via, address, info);
  const way = here ? "here" : via;
  const route = guideRoute(here ? "here" : "computer", via, state.ssh, origin, info);
  const profile = profileFor(state.client, here ? "" : state.machine);
  const lines = route && connectLines(state.client, route, profile, info);
  const approved = state.key !== "";
  // A key approved from a printed link may be of a client the guide doesn't know by name.
  const client = approved && !parseAsker(state.key) ? state.key : MCP_CLIENT_NAMES[state.client];
  // Over https the request names the client, not the profile.
  const names = way === "https" ? [profile, state.client] : [profile];

  const { waiting, keys, noRequests, connected, lost, asking } = useLineWatch({
    state,
    names,
    asked: lines !== null,
    onElsewhere: (key) => set({ key: key.name, since: key.createdAt }),
  });
  const steps = computerSteps({
    install: way === "https" && info.clientPackage !== null,
    add: way !== "https",
    asking: asking !== null,
    approved,
    connected,
  });
  // Another word or way is another profile, so another key to wait for.
  const change = (patch: Partial<GuideState>) => {
    device.another();
    set({ ...patch, key: "", since: "" });
  };
  const startOver = () => {
    change({});
    focusStep();
  };
  // The same word would answer "Already connected": the next one starts with it.
  const another = () => {
    change({});
    if (here) focusStep();
    else requestAnimationFrame(() => document.getElementById("guide-machine")?.focus());
  };
  const trouble = (
    <NothingHappens
      items={troubles(way).map((id) => ({
        sign: t(`settings.guide.trouble.${id}.sign`),
        answer: id === "already" && here ? t("settings.guide.alreadyHere", { profile }) : t(`settings.guide.trouble.${id}.answer`),
      }))}
    />
  );

  const announce = connected
    ? t("settings.guide.connected", { client })
    : lost
      ? t("settings.guide.lost")
      : approved
        ? t("settings.guide.waitingCall", { client })
        : asking
          ? t("settings.guide.asking", { name: asking.name })
          : "";

  const bodies = stepBodies({ t, state, info, lines, here, way, client, device });
  return (
    <SettingsPanel>
      {!here && (
        <div className="grid gap-4 sm:grid-cols-2 sm:items-start">
          <div className="flex min-w-0 flex-col gap-4 sm:col-span-2">
            <RouteFields id="guide" via={via} onVia={(v: Via) => change({ via: v })} address={address} ssh={state.ssh} onSsh={(ssh) => set({ ssh })} />
          </div>
          <Field>
            <FieldLabel htmlFor="guide-machine">{t("settings.guide.machine")}</FieldLabel>
            <Input
              id="guide-machine"
              size="lg"
              value={state.machine}
              maxLength={20}
              autoComplete="off"
              data-1p-ignore
              onChange={(e) => change({ machine: e.target.value })}
            />
            <FieldDescription>{t("settings.guide.machineHelp", { profile })}</FieldDescription>
          </Field>
        </div>
      )}
      {way === "ssh" && <SshKeyReach restrict={lines?.restrict ?? null} />}
      <Announce text={announce} />
      {connected && (
        <Connected
          name={client}
          action={
            <Button variant="outline" onClick={another}>
              {t("settings.guide.again")}
            </Button>
          }
        />
      )}
      <ol className="flex flex-col divide-y divide-border/70">
        {steps.map(({ id, state: at }: GuideStep, i) => (
          <Step key={id} n={i + 1} state={at} title={t(`settings.guide.step.${id}`, { client })}>
            {bodies[id]}
            {id === "ask" && asking && <p className="text-sm font-medium wrap-anywhere">{t("settings.guide.asking", { name: asking.name })}</p>}
            {id === "ask" && !asking && !approved && lines && (
              <>
                {noRequests ? (
                  <p className="text-sm text-muted-foreground">{t("settings.guide.noRequests")}</p>
                ) : waiting.isError ? (
                  <ErrorState error={waiting.error} onRetry={() => void waiting.refetch()} />
                ) : (
                  <Waiting>{t("settings.guide.waitingRequest")}</Waiting>
                )}
                {!noRequests && trouble}
              </>
            )}
            {id === "try" && approved && !connected && (
              <>
                {lost ? (
                  <p className="text-sm font-medium">{t("settings.guide.lost")}</p>
                ) : keys.isError ? (
                  <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
                ) : (
                  <Waiting>{t("settings.guide.waitingCall", { client })}</Waiting>
                )}
                {!lost && trouble}
                <Button variant={lost ? "outline" : "link"} size="sm" className={lost ? "self-start" : "self-start px-0"} onClick={startOver}>
                  {t(lost ? "settings.guide.askAgain" : "settings.guide.startOver")}
                </Button>
              </>
            )}
          </Step>
        ))}
      </ol>
    </SettingsPanel>
  );
}

/** Over SSH the key that carries the AI also reaches the server: said before the first command, with the way to narrow it. */
function SshKeyReach({ restrict }: { restrict: ConnectLines["restrict"] }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <Notice icon={KeyRoundIcon} title={t("settings.guide.sshReach")} detail={t("settings.guide.sshReachMore")} />
      {restrict && (
        <ExpandableDetails summary={t("settings.guide.restrict")}>
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{t("settings.guide.restrictHint")}</p>
            <PasteBlock line={restrict} label={t("settings.guide.restrictLabel")} />
          </div>
        </ExpandableDetails>
      )}
    </div>
  );
}

interface BodyInput {
  t: ReturnType<typeof useT>;
  state: GuideState;
  info: ConnectInfo;
  lines: ConnectLines | null;
  here: boolean;
  way: "here" | Via;
  client: string;
  device: ReturnType<typeof useDeviceCode>;
}

/** What each step holds; the live lines are added where the step is drawn. */
function stepBodies({ t, state, info, lines, here, way, client, device }: BodyInput): Partial<Record<StepId, React.ReactNode>> {
  const note = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;
  // A line with a gap is never shown: what is missing is asked for instead.
  const missing = note(t("settings.guide.needSsh"));
  return {
    install: lines?.install && (
      <>
        {note(t("settings.guide.installNote"))}
        <PasteBlock line={lines.install} label={t("settings.guide.installLabel")} />
      </>
    ),
    ask: lines ? (
      <>
        {note(t(here ? "settings.guide.runHere" : "settings.guide.runThere"))}
        <PasteBlock line={lines.ask} label={t("settings.guide.askLabel")} />
        {way === "https" && info.clientPackage === null && note(t("settings.guide.needsCommand"))}
        {way === "https" && state.client !== "claude-code" && note(t("settings.guide.pastePrinted", { client, file: MCP_CLIENT_FILES[state.client] ?? "" }))}
      </>
    ) : (
      missing
    ),
    approve: (
      <>
        {note(t("settings.guide.approveHint"))}
        <DeviceCodeForm
          id="connect-code"
          label={t("settings.connect.code")}
          device={device}
          texts={{
            after: t("settings.guide.afterCode"),
            next: t("settings.connect.next"),
            unknownCode: t("settings.connect.unknownCode"),
            done: (name) => t("settings.connect.done", { name }),
          }}
        />
      </>
    ),
    add: lines?.add ? (
      <>
        {note(t(lines.add.file === null ? "settings.guide.addTerminal" : "settings.guide.addFile", { client, file: lines.add.file ?? "" }))}
        <PasteBlock line={lines.add} label={t("settings.guide.addLabel", { client })} />
      </>
    ) : (
      missing
    ),
    try: (
      <>
        {note(t(way === "https" ? "settings.guide.tryRestart" : "settings.guide.tryHint", { client }))}
        <PasteBlock
          line={{ text: t("settings.guide.prompt"), file: null }}
          caption={t("settings.guide.promptCaption")}
          label={t("settings.guide.promptLabel")}
        />
      </>
    ),
  };
}
