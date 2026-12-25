import { useState, type ReactNode } from "react";
import {
  CompassIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  PlusIcon,
  ScanSearchIcon,
  ShieldAlertIcon,
  SparklesIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  AI_TARGETS,
  explorerPresetId,
  explorerPresets,
  isAiTemplate,
  isCheckerTemplate,
  isExplorerTemplate,
  SourcesPatch,
  type AiTarget,
  type BuiltinCheck,
  type ChainKey,
  type Settings,
  type Sources,
} from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useUpdateSources } from "@/hooks/use-settings";
import { chainName } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { HelpLink } from "@/features/help/help-link";
import { focusFirstInvalid, SettingsGroup, SettingsNote, SettingsRow, SettingsSaveBar, SettingsSection, SettingsSubhead } from "./settings-section";
import { ChainName } from "./number-field";
import { ServiceName } from "./service-name";
import { hostOf } from "./connections-model";
import { aiHost, checkerExample, explorerExample } from "./sources-model";

const MAX_CUSTOM = 10;
const nid = () => Math.random().toString(36).slice(2, 10);

interface ExplorerForm {
  preset: string;
  tx: string;
  address: string;
  token: string;
}

interface FormState {
  explorers: Partial<Record<ChainKey, ExplorerForm>>;
  disabled: BuiltinCheck[];
  custom: { id: string; name: string; urlTemplate: string }[];
  ai: { target: AiTarget; customTemplate: string };
}

function toForm(s: Sources, chains: ChainKey[]): FormState {
  const explorers: FormState["explorers"] = {};
  for (const chain of chains) {
    const own = s.explorers[chain];
    // explorerPresets() always starts with the built-in explorer of a real chain.
    explorers[chain] = own ? { preset: explorerPresetId(chain, own), ...own } : { preset: "default", ...explorerPresets(chain)[0]!.templates };
  }
  return {
    explorers,
    disabled: s.checkers.disabled,
    custom: s.checkers.custom,
    ai: { target: s.aiAssistant.target, customTemplate: s.aiAssistant.customTemplate ?? "" },
  };
}

interface CheckRow {
  id: BuiltinCheck;
  name?: string;
  label?: MessageKey;
  icon?: LucideIcon;
  help: MessageKey;
}

/** The built-in checks by what they are: links on the owner's own explorer, then independent checkers per network. */
const EXPLORER_CHECKS: CheckRow[] = [
  { id: "explorer", label: "settings.sources.linkExplorer", icon: ExternalLinkIcon, help: "settings.sources.linkExplorerHelp" },
  { id: "code", label: "settings.sources.linkCode", icon: FileCodeIcon, help: "settings.sources.linkCodeHelp" },
];
const INDEPENDENT_CHECKS: CheckRow[] = [
  { id: "goplus", name: "GoPlus", help: "settings.sources.linkEvm" },
  { id: "tokensniffer", name: "TokenSniffer", help: "settings.sources.linkEvm" },
  { id: "rugcheck", name: "RugCheck", help: "settings.sources.linkSolana" },
];

const AI_BRAND: Record<Exclude<AiTarget, "custom">, string> = { chatgpt: "ChatGPT", claude: "Claude", perplexity: "Perplexity" };

/** A link a template gives for an example value, or why there is none yet. */
function Example({ url, id }: { url: string | null; id?: string }) {
  const t = useT();
  if (url === null)
    return (
      <p id={id} className="text-sm text-muted-foreground">
        {t("settings.sources.exampleInvalid")}
      </p>
    );
  return (
    <p id={id} className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {t("settings.sources.example", { url: "" })}
      <span className="font-mono">{url}</span>
    </p>
  );
}

/** A labelled list inside a section, for checks that do the same kind of job. */
function SubGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SettingsSubhead>{title}</SettingsSubhead>
      <SettingsGroup list>{children}</SettingsGroup>
    </>
  );
}

interface Props {
  settings: Settings;
  chains: ChainKey[];
}

/** Explorers and contract checks in one form with one save bar; owner-only on the server. RPC nodes live in Connections. */
export function SourcesForm({ settings, chains }: Props) {
  const t = useT();
  const initial = toForm(settings.sources, chains);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSources();
  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const dirty = !same(form, initial);

  function setPreset(chain: ChainKey, preset: string) {
    const current = form.explorers[chain];
    if (!current) return;
    const found = explorerPresets(chain).find((p) => p.id === preset);
    patch({ explorers: { ...form.explorers, [chain]: found ? { preset, ...found.templates } : { ...current, preset } } });
  }

  function save() {
    const found: Record<string, string> = {};
    const out: Record<string, unknown> = {};

    if (!same(form.explorers, initial.explorers)) {
      const explorers = { ...settings.sources.explorers };
      for (const chain of chains) {
        const f = form.explorers[chain];
        if (!f) continue;
        if (f.preset === "default") {
          delete explorers[chain];
          continue;
        }
        const templates = { tx: f.tx.trim(), address: f.address.trim(), token: f.token.trim() };
        for (const [kind, value] of Object.entries(templates))
          if (!isExplorerTemplate(value)) found[`ex.${chain}.${kind}`] = t("settings.sources.invalidTemplate");
        explorers[chain] = templates;
      }
      out.explorers = explorers;
    }

    if (!same([form.disabled, form.custom], [initial.disabled, initial.custom])) {
      form.custom.forEach((c, i) => {
        if (c.name.trim() === "") found[`ck.${i}.name`] = t("settings.sources.nameRequired");
        if (!isCheckerTemplate(c.urlTemplate.trim())) found[`ck.${i}.url`] = t("settings.sources.invalidChecker");
      });
      out.checkers = { disabled: form.disabled, custom: form.custom.map((c) => ({ id: c.id, name: c.name.trim(), urlTemplate: c.urlTemplate.trim() })) };
    }

    if (!same(form.ai, initial.ai)) {
      const template = form.ai.customTemplate.trim();
      if (form.ai.target === "custom" && !isAiTemplate(template)) found.ai = t("settings.sources.invalidAi");
      out.aiAssistant = { target: form.ai.target, customTemplate: form.ai.target === "custom" ? template : null };
    }

    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusFirstInvalid();
      return void toast.error(t("settings.form.notSaved"), { description: t("settings.sources.fixFields") });
    }
    const parsed = SourcesPatch.safeParse(out);
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: serverText(parsed.error.issues[0]?.message) });
    // mutateAsync, not mutate's callbacks: a save remounts this form (new server state), and an unmounted observer drops them.
    update.mutateAsync(parsed.data).then(
      () => toast.success(t("settings.form.saved")),
      (e: Error) => toast.error(t("settings.form.notSaved"), { description: e.message }),
    );
  }

  const toggle = (id: BuiltinCheck, on: boolean) => patch({ disabled: on ? form.disabled.filter((d) => d !== id) : [...form.disabled, id] });
  const setCustom = (i: number, c: Partial<FormState["custom"][number]>) => patch({ custom: form.custom.map((x, j) => (j === i ? { ...x, ...c } : x)) });
  const aiOn = !form.disabled.includes("ai");
  const assistantHost = aiHost(form.ai.target, form.ai.customTemplate);

  const checkRow = (r: CheckRow) => (
    <SettingsRow
      as="li"
      inline
      key={r.id}
      htmlFor={`chk-${r.id}`}
      label={<ServiceName name={r.label ? t(r.label) : (r.name ?? r.id)} icon={r.icon} />}
      help={t(r.help)}
    >
      <Switch id={`chk-${r.id}`} checked={!form.disabled.includes(r.id)} onCheckedChange={(on) => toggle(r.id, on)} />
    </SettingsRow>
  );

  return (
    <>
      <SettingsSection
        id="explorers"
        icon={CompassIcon}
        title={t("settings.sources.explorersTitle")}
        description={t("settings.sources.explorersDesc")}
        action={<HelpLink topic="explorers" label="help.learnMore" />}
      >
        <SettingsGroup list>
          {chains.map((chain) => {
            const f = form.explorers[chain];
            if (!f) return null;
            const presets = explorerPresets(chain);
            return (
              <li key={chain}>
                <SettingsRow
                  label={<ChainName chain={chain} />}
                  help={f.preset === "custom" ? undefined : <span className="font-mono">{hostOf(explorerExample(f.address, chain, "address") ?? "")}</span>}
                >
                  <Select value={f.preset} onValueChange={(v) => setPreset(chain, v)}>
                    <SelectTrigger className="w-full sm:w-56" aria-label={t("settings.sources.explorerFor", { chain: chainName(chain) })}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {presets.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.id === "default" ? t("settings.sources.presetDefault", { name: p.name }) : p.name}
                          </SelectItem>
                        ))}
                        <SelectItem value="custom">{t("settings.sources.presetCustom")}</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </SettingsRow>
                {f.preset === "custom" && (
                  <div className="flex flex-col gap-3 border-t border-border/70 bg-muted/40 px-4 py-3.5 sm:px-5">
                    {(["tx", "address", "token"] as const).map((kind) => {
                      const id = `ex-${chain}-${kind}`;
                      const error = errors[`ex.${chain}.${kind}`];
                      return (
                        <div key={kind} className="flex flex-col gap-1">
                          <label htmlFor={id} className="text-sm font-medium">
                            {t(`settings.sources.tpl.${kind}`)}
                          </label>
                          <Input
                            id={id}
                            value={f[kind]}
                            onChange={(e) => patch({ explorers: { ...form.explorers, [chain]: { ...f, [kind]: e.target.value } } })}
                            placeholder={`https://explorer.example/${kind === "tx" ? "tx" : "address"}/{}`}
                            className="font-mono"
                            spellCheck={false}
                            autoComplete="off"
                            aria-invalid={Boolean(error)}
                            aria-describedby={`${id}-example`}
                          />
                          <Example id={`${id}-example`} url={explorerExample(f[kind], chain, kind)} />
                          {error && <FieldError>{error}</FieldError>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </li>
            );
          })}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection id="checkers" icon={ScanSearchIcon} title={t("settings.sources.checksTitle")} description={t("settings.sources.checksDesc")}>
        <SubGroup title={t("settings.sources.checksOnExplorer")}>{EXPLORER_CHECKS.map(checkRow)}</SubGroup>

        <SubGroup title={t("settings.sources.checksIndependent")}>
          {INDEPENDENT_CHECKS.map(checkRow)}
          <li>
            <SettingsNote>
              <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{t("settings.sources.checksNote")}</span>
            </SettingsNote>
          </li>
        </SubGroup>

        <SubGroup title={t("settings.sources.checksAi")}>
          <SettingsRow
            as="li"
            inline
            htmlFor="chk-ai"
            label={<ServiceName name={t("settings.sources.aiTitle")} icon={SparklesIcon} />}
            help={t("settings.sources.aiHelp")}
          >
            <Switch id="chk-ai" checked={aiOn} onCheckedChange={(on) => toggle("ai", on)} />
          </SettingsRow>
          {aiOn && (
            <SettingsRow
              as="li"
              label={t("settings.sources.assistant")}
              help={assistantHost ? t("settings.sources.aiOpens", { host: assistantHost }) : undefined}
              error={errors.ai}
            >
              <Select value={form.ai.target} onValueChange={(target) => patch({ ai: { ...form.ai, target: target as AiTarget } })}>
                <SelectTrigger className="w-full sm:w-56" aria-label={t("settings.sources.assistant")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {AI_TARGETS.map((target) => (
                      <SelectItem key={target} value={target}>
                        {target === "custom" ? t("settings.sources.aiCustom") : AI_BRAND[target]}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </SettingsRow>
          )}
          {aiOn && form.ai.target === "custom" && (
            <li className="flex flex-col gap-1 bg-muted/40 px-4 py-3.5 sm:px-5">
              <label htmlFor="ai-template" className="text-sm font-medium">
                {t("settings.sources.aiTemplate")}
              </label>
              <Input
                id="ai-template"
                value={form.ai.customTemplate}
                onChange={(e) => patch({ ai: { ...form.ai, customTemplate: e.target.value } })}
                placeholder="http://localhost:3000/?q={prompt}"
                className="font-mono"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(errors.ai)}
              />
              <p className="text-sm text-muted-foreground">{t("settings.sources.aiTemplateHelp")}</p>
            </li>
          )}
        </SubGroup>

        <SubGroup title={t("settings.sources.checksOwn")}>
          {form.custom.map((c, i) => {
            const urlId = `ck-${c.id}-url`;
            return (
              <li key={c.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-start sm:px-5">
                <div className="flex flex-col gap-1 sm:w-40 sm:shrink-0">
                  <Input
                    value={c.name}
                    onChange={(e) => setCustom(i, { name: e.target.value })}
                    placeholder={t("settings.sources.checkerName")}
                    maxLength={40}
                    aria-label={t("settings.sources.checkerName")}
                    aria-invalid={Boolean(errors[`ck.${i}.name`])}
                  />
                  {errors[`ck.${i}.name`] && <FieldError>{errors[`ck.${i}.name`]}</FieldError>}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <Input
                    id={urlId}
                    value={c.urlTemplate}
                    onChange={(e) => setCustom(i, { urlTemplate: e.target.value })}
                    placeholder="https://check.example/{chainId}/{address}"
                    aria-label={t("settings.sources.checkerUrl")}
                    aria-describedby={`${urlId}-example`}
                    className="font-mono"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={Boolean(errors[`ck.${i}.url`])}
                  />
                  {c.urlTemplate.trim() !== "" && <Example id={`${urlId}-example`} url={checkerExample(c.urlTemplate)} />}
                  {errors[`ck.${i}.url`] && <FieldError>{errors[`ck.${i}.url`]}</FieldError>}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="self-end text-muted-foreground sm:self-start"
                  aria-label={t("settings.sources.removeChecker", { name: c.name || String(i + 1) })}
                  onClick={() => patch({ custom: form.custom.filter((_, j) => j !== i) })}
                >
                  <Trash2Icon />
                </Button>
              </li>
            );
          })}
          <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">{t("settings.sources.customHelp")}</p>
            <Button
              type="button"
              variant="outline"
              disabled={form.custom.length >= MAX_CUSTOM}
              onClick={() => patch({ custom: [...form.custom, { id: nid(), name: "", urlTemplate: "" }] })}
            >
              <PlusIcon data-icon="inline-start" />
              {t("settings.sources.addChecker")}
            </Button>
          </li>
        </SubGroup>
      </SettingsSection>

      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        savedKey="sources"
        onSave={save}
        onDiscard={() => {
          setForm(initial);
          setErrors({});
        }}
      />
    </>
  );
}
