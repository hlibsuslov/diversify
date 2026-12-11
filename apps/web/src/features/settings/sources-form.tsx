import { useState } from "react";
import {
  CheckCircle2Icon,
  CompassIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  PlusIcon,
  ScanSearchIcon,
  ServerIcon,
  SparklesIcon,
  Trash2Icon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import {
  AI_TARGETS,
  BUILTIN_CHECKS,
  explorerPresetId,
  explorerPresets,
  isAiTemplate,
  isCheckerTemplate,
  isExplorerTemplate,
  isRpcUrl,
  SourcesPatch,
  type AiTarget,
  type BuiltinCheck,
  type ChainKey,
  type RpcTestResult,
  type Settings,
  type Sources,
} from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTestRpc, useUpdateSources } from "@/hooks/use-settings";
import { chainName } from "@/lib/chains";
import { useT, type MessageKey } from "@/lib/i18n";
import { SettingsGroup, SettingsNote, SettingsRow, SettingsSection } from "./settings-section";
import { ChainName } from "./settings-form";
import { ServiceName } from "./service-name";

const MAX_CUSTOM = 10;
const MAX_RPC = 5;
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
  /** One URL per line. */
  rpc: Partial<Record<ChainKey, string>>;
}

function toForm(s: Sources, chains: ChainKey[]): FormState {
  const explorers: FormState["explorers"] = {};
  const rpc: FormState["rpc"] = {};
  for (const chain of chains) {
    const own = s.explorers[chain];
    explorers[chain] = own ? { preset: explorerPresetId(chain, own), ...own } : { preset: "default", ...explorerPresets(chain)[0]!.templates };
    rpc[chain] = (s.rpc[chain] ?? []).join("\n");
  }
  return {
    explorers,
    disabled: s.checkers.disabled,
    custom: s.checkers.custom,
    ai: { target: s.aiAssistant.target, customTemplate: s.aiAssistant.customTemplate ?? "" },
    rpc,
  };
}

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url.slice(0, 40);
  }
};

const BUILTIN_ROWS: { id: BuiltinCheck; name?: string; label?: MessageKey; icon?: LucideIcon; help: MessageKey }[] = [
  { id: "explorer", label: "settings.sources.linkExplorer", icon: ExternalLinkIcon, help: "settings.sources.linkExplorerHelp" },
  { id: "code", label: "settings.sources.linkCode", icon: FileCodeIcon, help: "settings.sources.linkCodeHelp" },
  { id: "goplus", name: "GoPlus", help: "settings.sources.linkEvm" },
  { id: "tokensniffer", name: "TokenSniffer", help: "settings.sources.linkEvm" },
  { id: "rugcheck", name: "RugCheck", help: "settings.sources.linkSolana" },
];

const AI_BRAND: Record<Exclude<AiTarget, "custom">, string> = { chatgpt: "ChatGPT", claude: "Claude", perplexity: "Perplexity" };

interface Props {
  settings: Settings;
  /** The chains to configure, with where each one's RPC points now. */
  chains: { key: ChainKey; rpcHost: string | null }[];
}

/** Explorers, contract checks and RPC nodes in one form with one save bar; owner-only on the server. */
export function SourcesForm({ settings, chains }: Props) {
  const t = useT();
  const keys = chains.map((c) => c.key);
  const initial = toForm(settings.sources, keys);
  const [form, setForm] = useState<FormState>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const update = useUpdateSources();
  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const dirty = !same(form, initial);

  function setPreset(chain: ChainKey, preset: string) {
    const current = form.explorers[chain]!;
    const found = explorerPresets(chain).find((p) => p.id === preset);
    patch({ explorers: { ...form.explorers, [chain]: found ? { preset, ...found.templates } : { ...current, preset } } });
  }

  function save() {
    const found: Record<string, string> = {};
    const out: Record<string, unknown> = {};

    if (!same(form.explorers, initial.explorers)) {
      const explorers = { ...settings.sources.explorers };
      for (const chain of keys) {
        const f = form.explorers[chain]!;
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

    if (!same(form.rpc, initial.rpc)) {
      const rpc = { ...settings.sources.rpc };
      for (const chain of keys) {
        const urls = lines(form.rpc[chain] ?? "");
        if (urls.length > MAX_RPC) found[`rpc.${chain}`] = t("settings.sources.tooManyRpc", { max: MAX_RPC });
        else if (urls.some((u) => !isRpcUrl(u))) found[`rpc.${chain}`] = t("settings.sources.invalidRpc");
        if (urls.length > 0) rpc[chain] = urls;
        else delete rpc[chain];
      }
      out.rpc = rpc;
    }

    setErrors(found);
    if (Object.keys(found).length > 0) return void toast.error(t("settings.form.notSaved"), { description: t("settings.sources.fixFields") });
    const parsed = SourcesPatch.safeParse(out);
    if (!parsed.success) return void toast.error(t("settings.form.notSaved"), { description: parsed.error.issues[0]?.message });
    update.mutate(parsed.data, {
      onSuccess: () => toast.success(t("settings.form.saved")),
      onError: (e) => toast.error(t("settings.form.notSaved"), { description: e.message }),
    });
  }

  const toggle = (id: BuiltinCheck, on: boolean) => patch({ disabled: on ? form.disabled.filter((d) => d !== id) : [...form.disabled, id] });
  const setCustom = (i: number, c: Partial<FormState["custom"][number]>) => patch({ custom: form.custom.map((x, j) => (j === i ? { ...x, ...c } : x)) });
  const aiOn = !form.disabled.includes("ai");

  return (
    <>
      <SettingsSection id="explorers" icon={CompassIcon} title={t("settings.sources.explorersTitle")} description={t("settings.sources.explorersDesc")}>
        <SettingsGroup list>
          {chains.map(({ key: chain }) => {
            const f = form.explorers[chain]!;
            const presets = explorerPresets(chain);
            return (
              <li key={chain}>
                <SettingsRow label={<ChainName chain={chain} />}>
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
                    {(["tx", "address", "token"] as const).map((kind) => (
                      <div key={kind} className="flex flex-col gap-1">
                        <label htmlFor={`ex-${chain}-${kind}`} className="text-xs font-medium text-muted-foreground">
                          {t(`settings.sources.tpl.${kind}`)}
                        </label>
                        <Input
                          id={`ex-${chain}-${kind}`}
                          value={f[kind]}
                          onChange={(e) => patch({ explorers: { ...form.explorers, [chain]: { ...f, [kind]: e.target.value } } })}
                          placeholder={`https://explorer.example/${kind === "tx" ? "tx" : "address"}/{}`}
                          className="font-mono text-xs"
                          spellCheck={false}
                          autoComplete="off"
                          aria-invalid={Boolean(errors[`ex.${chain}.${kind}`])}
                        />
                        {errors[`ex.${chain}.${kind}`] && <FieldError>{errors[`ex.${chain}.${kind}`]}</FieldError>}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
          <li>
            <SettingsNote>{t("settings.sources.explorersNote")}</SettingsNote>
          </li>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection id="checkers" icon={ScanSearchIcon} title={t("settings.sources.checksTitle")} description={t("settings.sources.checksDesc")}>
        <SettingsGroup list>
          {BUILTIN_ROWS.map((r) => (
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
          ))}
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
            <SettingsRow as="li" label={t("settings.sources.assistant")} error={errors.ai}>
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
              <label htmlFor="ai-template" className="text-xs font-medium text-muted-foreground">
                {t("settings.sources.aiTemplate")}
              </label>
              <Input
                id="ai-template"
                value={form.ai.customTemplate}
                onChange={(e) => patch({ ai: { ...form.ai, customTemplate: e.target.value } })}
                placeholder="http://localhost:3000/?q={prompt}"
                className="font-mono text-xs"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(errors.ai)}
              />
              <p className="text-xs text-muted-foreground">{t("settings.sources.aiTemplateHelp")}</p>
            </li>
          )}
        </SettingsGroup>

        <SettingsGroup list>
          {form.custom.map((c, i) => (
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
                  value={c.urlTemplate}
                  onChange={(e) => setCustom(i, { urlTemplate: e.target.value })}
                  placeholder="https://check.example/{chainId}/{address}"
                  aria-label={t("settings.sources.checkerUrl")}
                  className="font-mono text-xs"
                  spellCheck={false}
                  autoComplete="off"
                  aria-invalid={Boolean(errors[`ck.${i}.url`])}
                />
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
          ))}
          <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
            <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">{t("settings.sources.customHelp")}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={form.custom.length >= MAX_CUSTOM}
              onClick={() => patch({ custom: [...form.custom, { id: nid(), name: "", urlTemplate: "" }] })}
            >
              <PlusIcon data-icon="inline-start" />
              {t("settings.sources.addChecker")}
            </Button>
          </li>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection id="rpc" icon={ServerIcon} title={t("settings.sources.rpcTitle")} description={t("settings.sources.rpcDesc")}>
        <SettingsGroup list>
          {chains.map((c) => (
            <RpcRow
              key={c.key}
              chain={c.key}
              using={c.rpcHost}
              value={form.rpc[c.key] ?? ""}
              error={errors[`rpc.${c.key}`]}
              onChange={(v) => patch({ rpc: { ...form.rpc, [c.key]: v } })}
            />
          ))}
          <li>
            <SettingsNote>{t("settings.sources.rpcNote")}</SettingsNote>
          </li>
        </SettingsGroup>
      </SettingsSection>

      {dirty && (
        <div
          className="sticky bottom-20 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card p-3 pl-4 shadow-lg md:bottom-4"
          role="region"
          aria-label={t("settings.form.unsaved")}
        >
          <span className="text-sm font-medium">{t("settings.form.unsaved")}</span>
          <span className="flex gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setForm(initial);
                setErrors({});
              }}
            >
              {t("settings.form.discard")}
            </Button>
            <Button onClick={save} disabled={update.isPending}>
              {update.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.form.save")}
            </Button>
          </span>
        </div>
      )}
    </>
  );
}

interface Probe {
  host: string;
  result: RpcTestResult;
}

/** The URLs of one chain, one per line, with a Test button that pings each without saving. */
function RpcRow({
  chain,
  using,
  value,
  error,
  onChange,
}: {
  chain: ChainKey;
  using: string | null;
  value: string;
  error: string | undefined;
  onChange: (v: string) => void;
}) {
  const t = useT();
  const test = useTestRpc();
  const [probes, setProbes] = useState<Probe[] | null>(null);
  const [busy, setBusy] = useState(false);
  const urls = lines(value);

  async function run() {
    setBusy(true);
    setProbes(null);
    const out = await Promise.all(
      urls.slice(0, MAX_RPC).map(async (url): Promise<Probe> => {
        const host = hostOf(url);
        if (!isRpcUrl(url)) return { host, result: { ok: false, blockHeight: null, latencyMs: null, error: t("settings.sources.invalidRpc") } };
        try {
          return { host, result: await test.mutateAsync({ chain: chain as Exclude<ChainKey, "mock">, url }) };
        } catch (e) {
          return { host, result: { ok: false, blockHeight: null, latencyMs: null, error: e instanceof Error ? e.message : String(e) } };
        }
      }),
    );
    setProbes(out);
    setBusy(false);
  }

  return (
    <li className="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-sm font-medium">
            <ChainName chain={chain} />
          </span>
          {using && <span className="truncate text-xs text-muted-foreground">{t("settings.sources.rpcUsing", { host: using })}</span>}
        </div>
        <Button type="button" variant="outline" size="sm" disabled={busy || urls.length === 0} onClick={() => void run()}>
          {busy && <Spinner data-icon="inline-start" />}
          {t("settings.sources.rpcTest")}
        </Button>
      </div>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("settings.sources.rpcPlaceholder")}
        aria-label={t("settings.sources.rpcFor", { chain: chainName(chain) })}
        className="min-h-9 font-mono text-xs"
        rows={Math.min(Math.max(urls.length, 1), MAX_RPC)}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={Boolean(error)}
      />
      {error && <FieldError>{error}</FieldError>}
      {probes && (
        <ul className="flex flex-col gap-1 text-xs" aria-live="polite">
          {probes.map((p, i) => (
            <li key={i} className="flex min-w-0 items-start gap-2">
              {p.result.ok ? (
                <CheckCircle2Icon className="mt-px size-3.5 shrink-0 text-success" aria-hidden="true" />
              ) : (
                <XCircleIcon className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden="true" />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-mono">{p.host}</span>
                <span className="text-muted-foreground">
                  {" · "}
                  {p.result.ok
                    ? t("settings.sources.rpcOk", { block: Number(p.result.blockHeight).toLocaleString(), ms: p.result.latencyMs ?? 0 })
                    : p.result.error}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
