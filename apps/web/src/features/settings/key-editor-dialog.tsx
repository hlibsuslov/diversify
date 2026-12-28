import { useId, useRef, useState, type FormEvent } from "react";
import { ExternalLinkIcon, KeyRoundIcon, LockIcon, PlugZapIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { useSaveProviders, useTestProvider, type ProviderItem } from "@/hooks/use-providers";
import { useT } from "@/lib/i18n";
import { CheckLine, type CheckResult, testMood } from "./connection-test";
import { MAX_KEY, parseDraft, saveBody, type DraftError } from "./connections-model";
import type { ProviderText } from "./connections-text";
import { BareField } from "./bare-field";
import { SecretInput } from "./secret-input";
import { HelpLink } from "@/features/help/help-link";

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
  const formId = useId();
  const env = item.source === "env";
  const saved = item.values[0] ?? null;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<DraftError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [testing, setTesting] = useState(false);
  const busy = useRef(false);
  const save = useSaveProviders();
  const test = useTestProvider();
  const typed = draft.trim() !== "";

  function close() {
    setDraft("");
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
      figure={<Mascot mood={testMood(testing, result, typed)} live className="size-15" />}
      title={title}
      description={text.purpose}
      footer={
        <>
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={close}>
            {env ? t("common.close") : t("common.cancel")}
          </Button>
          {!env && (
            <Button type="submit" size="sm" form={formId} loading={save.isPending} disabled={!typed}>
              {t("settings.connections.keyDialog.save")}
            </Button>
          )}
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
        <dl className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3 text-sm">
          <dt className="text-muted-foreground">{t("settings.connections.keyDialog.now")}</dt>
          <dd className={saved ? "font-mono [overflow-wrap:anywhere]" : undefined}>{now}</dd>
        </dl>

        <div className="flex flex-col gap-2.5">
          {env ? (
            <p className="text-sm text-muted-foreground">{t("settings.connections.envNote", { env: item.effect })}</p>
          ) : (
            <BareField
              id={fieldId}
              label={t("settings.connections.keyDialog.field")}
              aside={
                item.getItAt.startsWith("https://") && (
                  <a href={item.getItAt} target="_blank" rel="noreferrer noopener" className="flex items-center gap-1 text-link hover:underline">
                    {t("settings.connections.keyDialog.getKey")}
                    <ExternalLinkIcon className="size-3" aria-hidden="true" />
                    <span className="sr-only">{t("auth.picker.newTab")}</span>
                  </a>
                )
              }
              note={
                <span className="flex items-start gap-1.5">
                  <LockIcon className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  {t("settings.connections.keyDialog.help")}{" "}
                  {t(item.applies === "now" ? "settings.connections.keyDialog.appliesNow" : "settings.connections.keyDialog.appliesRestart")}
                </span>
              }
              error={error ? t(`settings.connections.${error}`, { max: MAX_KEY }) : undefined}
            >
              <SecretInput
                id={fieldId}
                name="provider-key"
                icon={KeyRoundIcon}
                value={draft}
                maxLength={MAX_KEY + 1}
                onChange={change}
                placeholder={t("settings.connections.keyDialog.placeholder")}
                aria-invalid={error !== null || undefined}
              />
            </BareField>
          )}

          <div className="flex items-center justify-between gap-x-3">
            <div aria-live="polite" aria-label={t("settings.connections.testResults")} role="status" className="min-w-0 px-3">
              {result && <CheckLine result={result} />}
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="ml-auto shrink-0"
              loading={testing}
              disabled={!typed && !saved}
              onClick={() => void runTest()}
            >
              <PlugZapIcon data-icon="inline-start" aria-hidden="true" />
              {typed ? t("settings.connections.keyDialog.testTyped") : saved ? t("settings.connections.keyDialog.testSaved") : t("settings.connections.test")}
            </Button>
          </div>
        </div>

        <HelpLink topic="service-keys" className="self-start px-3" />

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
