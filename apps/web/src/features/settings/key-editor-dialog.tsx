import { useId, useState, type FormEvent } from "react";
import { ActivityIcon, CircleHelpIcon, ExternalLinkIcon, KeyRoundIcon } from "lucide-react";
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
import { SecretInput } from "./secret-input";
import { HelpLink } from "@/features/help/help-link";

/** A new key lives only in this dialog. A saved key is never prefilled or revealed. */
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
  const save = useSaveProviders();
  const test = useTestProvider();
  const typed = draft.trim() !== "";

  function close() {
    change("");
    save.reset();
    onOpenChange(false);
  }

  function change(value: string) {
    setDraft(value);
    setError(null);
    setFailure(null);
    // Detach the per-request callbacks too, so a late reply cannot validate the next key.
    test.reset();
    setResult(null);
  }

  function runTest() {
    if (test.isPending || save.isPending) return;
    const { values, error: invalid } = parseDraft("key", draft);
    setError(invalid);
    if (invalid || (!values.length && !saved)) return;
    setResult(null);
    test.mutate(
      { id: item.id, ...(values[0] !== undefined && { value: values[0] }) },
      {
        onSuccess(outcome) {
          const first = outcome.results[0];
          setResult(first ? { ok: first.ok, latencyMs: first.latencyMs, message: first.message } : { ok: outcome.ok, latencyMs: null });
        },
        onError(e) {
          setResult({ ok: false, latencyMs: null, message: e.message });
        },
        onSettled: () => test.reset(),
      },
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (env || test.isPending || save.isPending) return;
    const { values, error: invalid } = parseDraft("key", draft);
    setError(invalid);
    if (invalid || values.length === 0) return;
    setFailure(null);
    try {
      await save.mutateAsync(saveBody(item.id, values));
      toast.success(t("settings.form.saved"));
      close();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
      save.reset();
    }
  }

  const title = saved && !env ? t("settings.connections.keyDialog.replaceTitle", { name: text.label }) : text.label;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      size="md"
      contentClassName="sm:max-w-lg"
      headerClassName="border-b-0 pt-4 pb-2 [&_h2]:leading-snug"
      bodyClassName="px-4 pt-2 pb-0 sm:px-5"
      footerClassName="flex-row justify-between gap-x-3 gap-y-1 border-0 bg-transparent pt-2 sm:px-5 sm:pt-3"
      figure={<Mascot mood={testMood(test.isPending, result, typed)} live className="size-15" />}
      title={title}
      description={text.purpose}
      footer={
        <>
          <div className="flex min-w-0 flex-1 items-center gap-2.5 max-sm:basis-full">
            <Button
              type="button"
              variant="link"
              size="sm"
              className="-mx-2 gap-1.5 px-2 text-link underline decoration-current/50 underline-offset-4 hover:decoration-current"
              loading={test.isPending}
              disabled={save.isPending || (!typed && !saved)}
              onClick={runTest}
            >
              <ActivityIcon className="size-3.5" aria-hidden="true" />
              {t("settings.connections.test")}
            </Button>
            <div aria-label={t("settings.connections.testResults")} role="status" className="min-w-0">
              {result && <CheckLine result={result} />}
            </div>
          </div>
          <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>button]:flex-1">
            <Button type="button" variant="ghost" className="text-muted-foreground" onClick={close}>
              {env ? t("common.close") : t("common.cancel")}
            </Button>
            {!env && (
              <Button type="submit" form={formId} loading={save.isPending} disabled={!typed || test.isPending}>
                {t("settings.connections.keyDialog.save")}
              </Button>
            )}
          </div>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-3" noValidate>
        {env ? (
          <div className="space-y-1 [overflow-wrap:anywhere]">
            {saved && <p className="font-mono">{saved}</p>}
            <p className="text-muted-foreground">{t("settings.connections.envNote", { env: item.effect })}</p>
            <HelpLink topic="service-keys" />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <KeyLabel fieldId={fieldId} url={item.getItAt} />
            <SecretInput
              id={fieldId}
              name="provider-key"
              icon={KeyRoundIcon}
              value={draft}
              maxLength={MAX_KEY + 1}
              onChange={change}
              placeholder={t("settings.connections.keyDialog.placeholder")}
              aria-invalid={error !== null || undefined}
              aria-describedby={`${fieldId}-note`}
              framed
            />
            <div id={`${fieldId}-note`} className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground empty:hidden">
              {error ? (
                <p role="alert" className="text-destructive">
                  {t(`settings.connections.${error}`, { max: MAX_KEY })}
                </p>
              ) : (
                <>
                  {saved && <span>{t("settings.connections.keyDialog.nowPanel", { value: saved })}</span>}
                  {item.applies !== "now" && <span>{t("settings.connections.keyDialog.appliesRestart")}</span>}
                </>
              )}
            </div>
          </div>
        )}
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

function KeyLabel({ fieldId, url }: { fieldId: string; url: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const guideId = useId();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center">
          <label htmlFor={fieldId} className="text-sm font-medium">
            {t("settings.connections.keyDialog.field")}
          </label>
          <button
            type="button"
            className="grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            aria-label={t("help.howToGetIt")}
            aria-expanded={expanded}
            aria-controls={guideId}
            onClick={() => setExpanded(!expanded)}
          >
            <CircleHelpIcon className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <KeyLink url={url} />
      </div>
      <p id={guideId} hidden={!expanded} className="text-sm text-muted-foreground">
        {t("settings.connections.keyDialog.guide")}
      </p>
    </>
  );
}

function KeyLink({ url }: { url: string }) {
  const t = useT();
  if (!url.startsWith("https://")) return <HelpLink topic="service-keys" />;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-link underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {t("settings.connections.keyDialog.getKey")}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
      <span className="sr-only">{t("auth.picker.newTab")}</span>
    </a>
  );
}
