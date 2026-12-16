import { useId, useState, type FormEvent, type ReactNode } from "react";
import { CheckCircle2Icon, ExternalLinkIcon, KeyRoundIcon, LockKeyholeIcon, RefreshCwIcon, ServerIcon, XCircleIcon, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { CHAINS } from "@diversify/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { ErrorState } from "@/components/common/states";
import { useProviders, useSaveProviders, useTestProvider, type ProviderItem, type ProviderTestOutcome } from "@/hooks/use-providers";
import { useT, type MessageKey, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { chainOf, hostOf, MAX_KEY, MAX_RPC, parseDraft, saveBody, splitLines, type DraftError } from "./connections-model";
import { SettingsGroup, SettingsSection } from "./settings-section";

type Layout = "page" | "step";
type Result = ProviderTestOutcome["results"][number];

const SOURCE_BADGE = { env: "info", panel: "success", default: "neutral", none: "outline" } as const;

const DRAFT_ERROR: Record<DraftError, MessageKey> = {
  tooMany: "settings.connections.tooMany",
  invalidUrl: "settings.connections.invalidUrl",
  keyTooLong: "settings.connections.keyTooLong",
};

/** The words the panel knows for each service key, in the owner's language; the server's English is the fallback for one it doesn't. */
const KEY_TEXT = {
  jupiter: {
    label: "settings.connections.items.jupiter.label",
    purpose: "settings.connections.items.jupiter.purpose",
    freeTier: "settings.connections.items.jupiter.freeTier",
  },
  uniswap: {
    label: "settings.connections.items.uniswap.label",
    purpose: "settings.connections.items.uniswap.purpose",
    freeTier: "settings.connections.items.uniswap.freeTier",
  },
  pyth: {
    label: "settings.connections.items.pyth.label",
    purpose: "settings.connections.items.pyth.purpose",
    freeTier: "settings.connections.items.pyth.freeTier",
  },
  coingecko: {
    label: "settings.connections.items.coingecko.label",
    purpose: "settings.connections.items.coingecko.purpose",
    freeTier: "settings.connections.items.coingecko.freeTier",
  },
} as const satisfies Record<string, { label: MessageKey; purpose: MessageKey; freeTier: MessageKey }>;

function describe(item: ProviderItem, t: Translate): { label: string; purpose: string; freeTier: string; getItAt: string } {
  const chain = chainOf(item.id);
  if (chain && Object.hasOwn(CHAINS, chain)) {
    return {
      label: t("settings.connections.rpcLabel", { chain: CHAINS[chain].name }),
      purpose: t("settings.connections.items.rpc.purpose"),
      freeTier: t("settings.connections.items.rpc.freeTier"),
      getItAt: t("settings.connections.items.rpc.getItAt"),
    };
  }
  const known = Object.hasOwn(KEY_TEXT, item.id) ? KEY_TEXT[item.id as keyof typeof KEY_TEXT] : undefined;
  if (!known) return { label: item.label, purpose: item.purpose, freeTier: item.freeTier, getItAt: item.getItAt };
  return { label: t(known.label), purpose: t(known.purpose), freeTier: t(known.freeTier), getItAt: item.getItAt };
}

/** RPC endpoints and service keys: what each is for, where its value comes from, and fields to test, save and clear it. */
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
      {view.restartRequired && (
        <Alert variant="warning">
          <RefreshCwIcon aria-hidden="true" />
          <AlertTitle>{t("settings.connections.restartTitle")}</AlertTitle>
          <AlertDescription>{t("settings.connections.restartDesc")}</AlertDescription>
        </Alert>
      )}
      <p className="flex items-start gap-2.5 text-sm text-muted-foreground">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.connections.ownKeys")}</span>
      </p>
      {rpc.length > 0 && (
        <Group layout={layout} icon={ServerIcon} title={t("settings.connections.rpcTitle")} description={t("settings.connections.rpcDesc")}>
          {rpc.map((item) => (
            <ProviderRow key={item.id} item={item} />
          ))}
        </Group>
      )}
      {keys.length > 0 && (
        <Group layout={layout} icon={KeyRoundIcon} title={t("settings.connections.keysTitle")} description={t("settings.connections.keysDesc")}>
          {keys.map((item) => (
            <ProviderRow key={item.id} item={item} />
          ))}
        </Group>
      )}
    </div>
  );
}

/** A titled list of rows: a Settings section on the settings page, a plain heading above the list inside the setup flow. */
function Group({ layout, icon, title, description, children }: { layout: Layout; icon: LucideIcon; title: string; description: string; children: ReactNode }) {
  const headingId = useId();
  if (layout === "page")
    return (
      <SettingsSection icon={icon} title={title} description={description}>
        <SettingsGroup list>{children}</SettingsGroup>
      </SettingsSection>
    );
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-0.5">
        <h2 id={headingId} className="text-sm font-semibold">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <SettingsGroup list>{children}</SettingsGroup>
    </section>
  );
}

function ProviderRow({ item }: { item: ProviderItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const editorId = useId();
  const text = describe(item, t);
  const action = open
    ? t("common.close")
    : item.source === "env"
      ? t("settings.connections.details")
      : item.source === "none"
        ? t("settings.connections.setUp")
        : t("settings.connections.change");
  return (
    <li id={`provider-${item.id}`} className="flex scroll-mt-32 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
            {text.label}
            <Badge variant={item.source === "none" && item.required ? "warning" : SOURCE_BADGE[item.source]}>
              {t(`settings.connections.source.${item.source}`)}
            </Badge>
          </div>
          {item.kind === "key" && <p className="text-sm text-muted-foreground">{text.purpose}</p>}
          <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {item.values.length > 0 ? item.values.join(" · ") : t("settings.connections.nothingSet")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={editorId}
          aria-label={t("settings.connections.rowAction", { action, name: text.label })}
          onClick={() => setOpen(!open)}
        >
          {action}
        </Button>
      </div>
      {open && (
        <div id={editorId}>
          <ProviderEditor item={item} text={text} onSaved={() => setOpen(false)} />
        </div>
      )}
    </li>
  );
}

function ProviderEditor({ item, text, onSaved }: { item: ProviderItem; text: ReturnType<typeof describe>; onSaved: () => void }) {
  const t = useT();
  const fieldId = useId();
  const helpId = useId();
  const rpc = item.kind === "rpc";
  const env = item.source === "env";
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<DraftError | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const save = useSaveProviders();
  const test = useTestProvider();
  const typed = draft.trim() !== "";
  const getItAt = text.getItAt.startsWith("https://") ? text.getItAt : null;

  function change(value: string) {
    setDraft(value);
    setError(null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const { values, error: invalid } = parseDraft(item.kind, draft);
    setError(invalid);
    if (invalid || values.length === 0) return;
    save.mutate(saveBody(item.id, values), {
      onSuccess: () => {
        toast.success(t("settings.form.saved"));
        onSaved();
      },
      onError: (e) => toast.error(t("settings.form.notSaved"), { description: e.message }),
    });
  }

  async function clear() {
    try {
      await save.mutateAsync(saveBody(item.id, null));
      toast.success(t("settings.connections.cleared"));
    } catch (e) {
      toast.error(t("settings.form.notSaved"), { description: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }

  // What is typed is tested before it is saved (one request per URL: the server takes one value at a time); with nothing typed,
  // the saved or environment value is tested. A result never repeats the typed text, only the host of a URL.
  async function runTest() {
    const { values, error: invalid } = parseDraft(item.kind, draft);
    setError(invalid);
    if (invalid) return;
    setTesting(true);
    setResults(null);
    const targets = values.length > 0 ? values : [undefined];
    const outcomes = await Promise.all(
      targets.map(async (value): Promise<Result[]> => {
        try {
          return (await test.mutateAsync({ id: item.id, ...(value !== undefined && { value }) })).results;
        } catch (e) {
          const target = value === undefined || !rpc ? text.label : hostOf(value);
          return [{ target, ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) }];
        }
      }),
    );
    setResults(outcomes.flat());
    setTesting(false);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 border-t border-border/70 bg-muted/40 px-4 py-3.5 sm:px-5">
      {rpc && <p className="text-sm text-muted-foreground">{text.purpose}</p>}
      <p className="text-xs text-muted-foreground">
        {text.freeTier}
        {getItAt ? (
          <>
            {" "}
            <a
              href={getItAt}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 rounded-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:bg-accent"
            >
              {t("settings.connections.getIt", { host: hostOf(getItAt) })}
              <ExternalLinkIcon className="size-3" aria-hidden="true" />
              <span className="sr-only">{t("auth.picker.newTab")}</span>
            </a>
          </>
        ) : (
          rpc && ` ${text.getItAt}`
        )}
      </p>

      {env ? (
        <p className="text-sm text-muted-foreground">{t("settings.connections.envNote", { env: item.effect })}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={fieldId} className="text-xs font-medium text-muted-foreground">
            {t(rpc ? "settings.connections.rpcField" : "settings.connections.keyField")}
          </label>
          {rpc ? (
            <Textarea
              id={fieldId}
              value={draft}
              onChange={(e) => change(e.target.value)}
              placeholder={t("settings.connections.rpcPlaceholder")}
              rows={Math.min(Math.max(splitLines(draft).length, 1), MAX_RPC)}
              className="min-h-9 font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error !== null}
              aria-describedby={helpId}
            />
          ) : (
            <Input
              id={fieldId}
              type="password"
              value={draft}
              onChange={(e) => change(e.target.value)}
              placeholder={t("settings.connections.keyPlaceholder")}
              className="font-mono text-xs"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error !== null}
              aria-describedby={helpId}
            />
          )}
          <p id={helpId} className="text-xs text-muted-foreground">
            {rpc && `${t("settings.connections.rpcHelp", { max: MAX_RPC })} `}
            {t("settings.connections.writeOnly")}
          </p>
          {error && <FieldError>{t(DRAFT_ERROR[error], { max: error === "keyTooLong" ? MAX_KEY : MAX_RPC })}</FieldError>}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={testing || (!typed && item.source === "none")} onClick={() => void runTest()}>
          {testing && <Spinner data-icon="inline-start" />}
          {t("settings.connections.test")}
        </Button>
        {!env && (
          <Button type="submit" size="sm" disabled={!typed || save.isPending}>
            {save.isPending && <Spinner data-icon="inline-start" />}
            {t("settings.connections.save")}
          </Button>
        )}
        {item.source === "panel" && (
          <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setClearing(true)}>
            {t("settings.connections.clear")}
          </Button>
        )}
      </div>

      <div aria-live="polite">
        {results && (
          <ul aria-label={t("settings.connections.testResults")} className="flex flex-col gap-1 text-xs">
            {results.map((r, i) => (
              <li key={i} className="flex min-w-0 items-start gap-2">
                {r.ok ? (
                  <CheckCircle2Icon className="mt-px size-3.5 shrink-0 text-success" aria-hidden="true" />
                ) : (
                  <XCircleIcon className="mt-px size-3.5 shrink-0 text-destructive" aria-hidden="true" />
                )}
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-mono">{r.target}</span>
                  <span className="text-muted-foreground">
                    {" · "}
                    {r.ok && r.latencyMs !== null ? t("settings.connections.testOk", { ms: r.latencyMs }) : r.message}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {!env && <p className="text-xs text-muted-foreground">{t("settings.connections.envVar", { env: item.effect })}</p>}

      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title={t("settings.connections.clearTitle", { name: text.label })}
        description={t("settings.connections.clearDesc")}
        confirmLabel={t("settings.connections.clear")}
        destructive
        pending={save.isPending}
        onConfirm={clear}
      />
    </form>
  );
}
