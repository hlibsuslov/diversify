import { useId, useRef, useState, type FormEvent } from "react";
import { ExternalLinkIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Modal } from "@/components/common/modal";
import { useSaveProviders, useTestProvider, type ProviderItem } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { CheckLine, type CheckResult } from "./connection-test";
import { hostOf, MAX_KEY, parseDraft, saveBody, type DraftError } from "./connections-model";
import { APPLIES_AT_ONCE, type ProviderText } from "./connections-text";

/**
 * Sets up, replaces or shows one service key. The key is typed into an empty password field and lives only in this
 * dialog's state: cleared on close and after saving, never prefilled (the server sends only a mask), and the mutations
 * drop it from their cache (gcTime 0). What is saved stays in use until the new value is accepted by the server.
 */
export function KeyEditorDialog({
  item,
  text,
  open,
  onOpenChange,
}: {
  item: ProviderItem;
  text: ProviderText;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const fieldId = useId();
  const helpId = useId();
  const formId = useId();
  const env = item.source === "env";
  const saved = item.values[0] ?? null;
  const [draft, setDraft] = useState("");
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<DraftError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [testing, setTesting] = useState(false);
  const busy = useRef(false);
  const save = useSaveProviders();
  const test = useTestProvider();
  const typed = draft.trim() !== "";
  const getItAt = text.getItAt.startsWith("https://") ? text.getItAt : null;

  function close() {
    setDraft("");
    setReveal(false);
    setError(null);
    setFailure(null);
    setResult(null);
    save.reset();
    test.reset();
    onOpenChange(false);
  }

  function change(value: string) {
    setDraft(value);
    setError(null);
    // A result belongs to the value that was tested, not to what is typed now.
    setResult(null);
  }

  async function runTest() {
    if (busy.current) return;
    const { values, error: invalid } = parseDraft("key", draft);
    setError(invalid);
    if (invalid) return;
    busy.current = true;
    setTesting(true);
    setResult(null);
    try {
      const outcome = await test.mutateAsync({ id: item.id, ...(values[0] !== undefined && { value: values[0] }) });
      const first = outcome.results[0];
      setResult(first ? { ok: first.ok, latencyMs: first.latencyMs, message: first.message } : { ok: outcome.ok, latencyMs: null });
    } catch (e) {
      setResult({ ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) });
    } finally {
      test.reset();
      busy.current = false;
      setTesting(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (env || save.isPending) return;
    const { values, error: invalid } = parseDraft("key", draft);
    setError(invalid);
    if (invalid || values.length === 0) return;
    setFailure(null);
    try {
      await save.mutateAsync(saveBody(item.id, values));
      toast.success(t("settings.form.saved"));
      close();
    } catch (e) {
      // The saved key, if any, is still the one in use: the server changes nothing on a refused request.
      setFailure(e instanceof Error ? e.message : String(e));
      save.reset();
    }
  }

  const title = env ? text.label : t(saved ? "settings.connections.keyDialog.replaceTitle" : "settings.connections.keyDialog.setUpTitle", { name: text.label });
  const now = !saved
    ? t("settings.connections.keyDialog.nowNone")
    : env
      ? t("settings.connections.keyDialog.nowEnv", { value: saved, env: item.effect })
      : t("settings.connections.keyDialog.nowPanel", { value: saved });

  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      size="md"
      title={title}
      description={text.purpose}
      footer={
        <>
          <Button type="button" variant="outline" onClick={close}>
            {env ? t("common.close") : t("common.cancel")}
          </Button>
          {!env && (
            <Button type="submit" form={formId} loading={save.isPending} disabled={!typed}>
              {t("settings.connections.keyDialog.save")}
            </Button>
          )}
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t("settings.connections.keyDialog.now")}</dt>
          <dd className={saved ? "font-mono text-[0.8125rem] [overflow-wrap:anywhere]" : undefined}>{now}</dd>
        </dl>

        <div className="flex flex-col gap-2.5">
          {env ? (
            <p className="text-sm text-muted-foreground">{t("settings.connections.envNote", { env: item.effect })}</p>
          ) : (
            <Field>
              <FieldLabel htmlFor={fieldId}>{t("settings.connections.keyDialog.field")}</FieldLabel>
              <InputGroup size="xl">
                <InputGroupInput
                  id={fieldId}
                  name="provider-key"
                  type={reveal ? "text" : "password"}
                  value={draft}
                  maxLength={MAX_KEY + 1}
                  onChange={(e) => change(e.target.value)}
                  placeholder={t("settings.connections.keyDialog.placeholder")}
                  className="h-full px-3.5 font-mono text-sm"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  data-1p-ignore
                  data-lpignore="true"
                  aria-invalid={error !== null || undefined}
                  aria-describedby={helpId}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-sm"
                    aria-label={t(reveal ? "settings.connections.keyDialog.hide" : "settings.connections.keyDialog.show")}
                    aria-pressed={reveal}
                    disabled={!typed}
                    onClick={() => setReveal((v) => !v)}
                  >
                    {reveal ? <EyeOffIcon /> : <EyeIcon />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription id={helpId}>{t("settings.connections.keyDialog.help")}</FieldDescription>
              {error && <FieldError>{t(`settings.connections.${error}`, { max: MAX_KEY })}</FieldError>}
            </Field>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button type="button" variant="outline" loading={testing} disabled={!typed && !saved} onClick={() => void runTest()}>
              {typed ? t("settings.connections.keyDialog.testTyped") : saved ? t("settings.connections.keyDialog.testSaved") : t("settings.connections.test")}
            </Button>
            <div aria-live="polite" aria-label={t("settings.connections.testResults")} role="status" className="min-w-0">
              {result && <CheckLine result={result} />}
            </div>
          </div>
        </div>

        <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground">
          {!env && <li>{t(APPLIES_AT_ONCE.has(item.id) ? "settings.connections.keyDialog.appliesNow" : "settings.connections.keyDialog.appliesRestart")}</li>}
          {item.id === "uniswap" && <li>{t("settings.connections.keyDialog.uniswapVenue")}</li>}
          <li>
            {text.freeTier}
            {getItAt && (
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
            )}
          </li>
          {!env && <li className="text-xs">{t("settings.connections.envVar", { env: item.effect })}</li>}
        </ul>

        {failure && (
          <Alert variant="destructive">
            <AlertDescription className="[overflow-wrap:anywhere]">
              {t("settings.form.notSaved")}: {failure}
            </AlertDescription>
          </Alert>
        )}
      </form>
    </Modal>
  );
}
