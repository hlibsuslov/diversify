import { useId, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { ArrowDownIcon, ArrowUpIcon, EyeIcon, EyeOffIcon, LinkIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import type { ChainKey } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { ErrorState } from "@/components/common/states";
import { useSaveProviders, useTestProvider, type ProviderItem } from "@/hooks/use-providers";
import { useSettings, useTestRpc } from "@/hooks/use-settings";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CheckLine, type CheckResult, outcomeOf, testMood } from "./connection-test";
import {
  addEntries,
  chainOf,
  listChanged,
  MAX_RPC,
  maskRpcUrl,
  moveEntry,
  newEntry,
  saveBody,
  splitLines,
  type DraftError,
  type RpcEntry,
} from "./connections-model";
import type { ProviderText } from "./connections-text";
import { BARE, BareField } from "./bare-field";
import { INSIDE, PasteButton } from "./secret-input";
import { HelpLink } from "@/features/help/help-link";

const NO_URLS: string[] = [];

type Tested = { target: string; result: CheckResult };

/** Acts what the test of the endpoints in use, or of the list, came to. */
function TestedMascot({
  testing,
  typed,
  current,
  list,
  results,
}: {
  testing: boolean;
  typed: boolean;
  current: Tested[] | null;
  list: RpcEntry[];
  results: Record<string, CheckResult>;
}) {
  const outcomes = current?.map((c) => c.result) ?? list.map((entry) => results[entry.id]);
  return <Mascot mood={testMood(testing, outcomeOf(outcomes, typed), typed)} live className="size-15" />;
}

/**
 * The RPC endpoints of one chain: the owner's own list, in the order they are tried, to reorder, remove, add to, test
 * and save. The full URLs come from the owner's settings (they may hold a key) and stay in memory; the dialog shows
 * only `maskRpcUrl`, so moving or removing an entry never reveals it. Testing checks each URL's network and saves
 * nothing; Save replaces the chain's list, which the server applies to that chain at once.
 * Everything typed, moved or tested is dropped when the dialog closes, so it opens again on the saved list.
 */
export function RpcEditorDialog({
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
  const formId = useId();
  const fieldId = useId();
  const chain = chainOf(item.id) as Exclude<ChainKey, "mock">;
  const settings = useSettings();
  const savedUrls = settings.data?.sources.rpc[chain] ?? NO_URLS;
  const savedEntries = useMemo(() => savedUrls.map(newEntry), [savedUrls]);
  // null until the owner changes something: the list then follows the saved one, also when settings load after opening.
  const [edited, setEdited] = useState<RpcEntry[] | null>(null);
  const list = edited ?? savedEntries;
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<DraftError | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, CheckResult>>({});
  const [current, setCurrent] = useState<Tested[] | null>(null);
  const [testing, setTesting] = useState(false);
  // The entries whose full URL is on the screen; all hidden again when the dialog closes.
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const busy = useRef(false);
  const listRef = useRef<HTMLOListElement>(null);
  const emptyRef = useRef<HTMLParagraphElement>(null);
  const save = useSaveProviders();
  const testRpc = useTestRpc();
  const testCurrent = useTestProvider();
  const loading = item.source === "panel" && settings.isPending;
  const failed = item.source === "panel" && settings.isError;
  const changed = listChanged(savedUrls, list);
  const typed = draft.trim() !== "";

  function close() {
    setEdited(null);
    setDraft("");
    setError(null);
    setFailure(null);
    setResults({});
    setCurrent(null);
    setShown(new Set());
    onOpenChange(false);
  }

  function changeDraft(value: string) {
    setDraft(value);
    setError(null);
  }

  /** Adds what is typed to the end of the list; false when a line is refused (the error then stands under the field). */
  function add(): boolean {
    const next = addEntries(list, draft);
    setError(next.error);
    if (next.error) return false;
    if (typed) {
      setEdited(next.list);
      setDraft("");
    }
    return true;
  }

  function toggleShown(id: string) {
    setShown((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function move(index: number, delta: -1 | 1) {
    setEdited(moveEntry(list, index, delta));
  }

  function remove(index: number) {
    setEdited(list.filter((_, i) => i !== index));
    // Focus stays in the list (or on what replaces it) instead of falling back to the page.
    requestAnimationFrame(() => (listRef.current ?? emptyRef.current)?.focus());
  }

  // One run at a time: the button is busy until every URL has answered. Results stay with the entry they were taken for.
  async function runTest() {
    if (busy.current) return;
    busy.current = true;
    setTesting(true);
    try {
      if (list.length === 0) {
        setCurrent(null);
        const outcome = await testCurrent.mutateAsync({ id: item.id }).catch((e: unknown) => ({
          results: [{ target: text.label, ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) }],
        }));
        setCurrent(outcome.results.map((r) => ({ target: r.target, result: { ok: r.ok, latencyMs: r.latencyMs, message: r.message } })));
        return;
      }
      const tested = await Promise.all(
        list.map(async (entry): Promise<[string, CheckResult]> => {
          try {
            const r = await testRpc.mutateAsync({ chain, url: entry.url });
            return [entry.id, { ok: r.ok, latencyMs: r.latencyMs, block: r.blockHeight, message: r.error }];
          } catch (e) {
            return [entry.id, { ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) }];
          }
        }),
      );
      setResults((r) => ({ ...r, ...Object.fromEntries(tested) }));
    } finally {
      testRpc.reset();
      testCurrent.reset();
      busy.current = false;
      setTesting(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    // A URL typed but not added yet is part of what the owner means to save.
    const next = typed ? addEntries(list, draft) : { list, error: null };
    setError(next.error);
    if (next.error) return;
    if (typed) {
      setEdited(next.list);
      setDraft("");
    }
    if (!listChanged(savedUrls, next.list)) return close();
    setFailure(null);
    try {
      await save.mutateAsync(
        saveBody(
          item.id,
          next.list.map((entry) => entry.url),
        ),
      );
      toast.success(t("settings.form.saved"));
      close();
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      save.reset();
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      size="md"
      figure={<TestedMascot testing={testing} typed={typed} current={current} list={list} results={results} />}
      title={text.label}
      description={text.purpose}
      footer={
        <>
          <HelpLink topic="rpc" className="mr-auto" />
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="sm" form={formId} loading={save.isPending} disabled={loading || failed || (!changed && !typed)}>
            {t("settings.connections.save")}
          </Button>
        </>
      }
    >
      {loading ? (
        <Skeleton className="h-40 w-full rounded-xl" role="status" aria-label={t("settings.connections.loading")} />
      ) : failed ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <form id={formId} onSubmit={(e) => void submit(e)} className="flex flex-col gap-5" noValidate>
          <section className="flex flex-col gap-2" aria-labelledby={`${formId}-list`}>
            <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
              <h3 id={`${formId}-list`} className="min-w-0 flex-1 basis-48 text-sm font-medium">
                {t("settings.connections.rpcDialog.listLabel")}
              </h3>
              <Button
                type="button"
                size="sm"
                variant="link"
                className="h-auto p-0"
                loading={testing}
                disabled={list.length === 0 && item.source === "none"}
                onClick={() => void runTest()}
              >
                {list.length === 0 ? t("settings.connections.rpcDialog.testCurrent") : t("settings.connections.rpcDialog.testAll")}
              </Button>
            </div>
            {list.length > 0 ? (
              <ol ref={listRef} tabIndex={-1} className="divide-y divide-border/70 rounded-xl ring-1 ring-foreground/10 outline-none">
                {list.map((entry, i) => {
                  const masked = maskRpcUrl(entry.url);
                  const name = `${i + 1}. ${masked}`;
                  return (
                    <li key={entry.id} className="flex flex-col gap-1 py-2 pr-2 pl-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm text-muted-foreground">
                          {i + 1} · {t(i === 0 ? "settings.connections.rpcDialog.primary" : "settings.connections.rpcDialog.backup")}
                        </span>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {masked !== entry.url && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t(
                                shown.has(entry.id) ? "settings.connections.rpcDialog.hideEndpoint" : "settings.connections.rpcDialog.showEndpoint",
                                {
                                  name,
                                },
                              )}
                              aria-pressed={shown.has(entry.id)}
                              onClick={() => toggleShown(entry.id)}
                            >
                              {shown.has(entry.id) ? <EyeOffIcon /> : <EyeIcon />}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("settings.connections.rpcDialog.moveUp", { name })}
                            disabled={i === 0}
                            onClick={() => move(i, -1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("settings.connections.rpcDialog.moveDown", { name })}
                            disabled={i === list.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            <ArrowDownIcon />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="text-muted-foreground hover:text-destructive"
                            aria-label={t("settings.connections.rpcDialog.removeEndpoint", { name })}
                            onClick={() => remove(i)}
                          >
                            <Trash2Icon />
                          </Button>
                        </div>
                      </div>
                      <span className="pr-1 font-mono text-sm [overflow-wrap:anywhere]">{shown.has(entry.id) ? entry.url : masked}</span>
                      <CheckLine result={results[entry.id] ?? null} chainName={text.chain ?? undefined} />
                    </li>
                  );
                })}
              </ol>
            ) : (
              <FallbackEndpoints item={item} current={current} chainName={text.chain} emptyRef={emptyRef} />
            )}
          </section>

          <div className="flex flex-col gap-2">
            <BareField
              id={fieldId}
              label={t("settings.connections.rpcDialog.addLabel")}
              note={t("settings.connections.rpcDialog.addHelp", { max: MAX_RPC })}
              error={error ? t(`settings.connections.${error}`, { max: MAX_RPC }) : undefined}
            >
              <div className="relative">
                <LinkIcon className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" aria-hidden="true" />
                <textarea
                  id={fieldId}
                  name="rpc-endpoints"
                  value={draft}
                  onChange={(e) => changeDraft(e.target.value)}
                  placeholder={t("settings.connections.rpcDialog.addPlaceholder")}
                  rows={Math.min(Math.max(splitLines(draft).length, 1), MAX_RPC)}
                  className={cn(BARE, "field-sizing-content resize-none py-2.5 pr-24 pl-9 font-mono")}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  aria-invalid={error !== null || undefined}
                />
                {typed ? (
                  <button type="button" className={cn(INSIDE, "absolute top-1.5 right-1 text-link")} onClick={() => void add()}>
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    {t("settings.connections.rpcDialog.add")}
                  </button>
                ) : (
                  <PasteButton className="absolute top-1.5 right-1" onPaste={changeDraft} />
                )}
              </div>
            </BareField>
          </div>

          {failure && (
            <Alert variant="destructive">
              <AlertDescription className="[overflow-wrap:anywhere]">
                {t("settings.form.notSaved")}: {failure}
              </AlertDescription>
            </Alert>
          )}
        </form>
      )}
    </Modal>
  );
}

function FallbackEndpoints({
  item,
  current,
  chainName,
  emptyRef,
}: {
  item: ProviderItem;
  current: Tested[] | null;
  chainName: string | null;
  emptyRef: RefObject<HTMLParagraphElement | null>;
}) {
  const t = useT();
  const fallback =
    item.source === "env"
      ? t("settings.connections.rpcDialog.fallbackEnv", { env: item.effect })
      : item.source === "default"
        ? t("settings.connections.rpcDialog.fallbackDefault")
        : item.source === "panel"
          ? t("settings.connections.rpcDialog.fallbackPanel", { env: item.effect })
          : t("settings.connections.rpcDialog.fallbackNone");

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-muted/50 px-3 py-3 text-sm">
      <p ref={emptyRef} tabIndex={-1} className="text-muted-foreground outline-none">
        {fallback}
      </p>
      {item.source !== "panel" && item.values.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">{t("settings.connections.rpcDialog.inUse")}</span>
          <ul className="flex flex-col gap-1.5">
            {(current ?? item.values.map((v) => ({ target: v, result: null }))).map((c, i) => (
              <li key={i} className="flex flex-col gap-0.5">
                <span className="font-mono [overflow-wrap:anywhere]">{maskRpcUrl(c.target)}</span>
                {current && <CheckLine result={c.result} chainName={chainName ?? undefined} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
