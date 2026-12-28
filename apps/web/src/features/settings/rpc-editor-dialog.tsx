import { useId, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { ArrowDownIcon, ArrowUpIcon, EyeIcon, EyeOffIcon, Trash2Icon } from "lucide-react";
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
import { CONNECTION_MODAL, ConnectionActions } from "./connection-dialog";
import { CheckLine, type CheckResult, outcomeOf, testMood } from "./connection-test";
import { addEntries, chainOf, listChanged, maskRpcUrl, moveEntry, newEntry, saveBody, type DraftError, type RpcEntry } from "./connections-model";
import type { ProviderText } from "./connections-text";
import { RpcInput } from "./rpc-input";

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
  const outcomes = list.length ? list.map((entry) => results[entry.id]) : (current?.map((c) => c.result) ?? []);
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
  const probe = useRef(0);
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
    probe.current++;
    testRpc.reset();
    testCurrent.reset();
    setTesting(false);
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
    setFailure(null);
  }

  /** Add, Test and Save all validate the same draft. Only Save writes the list to the server. */
  function add(): RpcEntry[] | null {
    if (!typed) return list;
    const next = addEntries(list, draft);
    setError(next.error);
    if (next.error) return null;
    setEdited(next.list);
    setDraft("");
    return next.list;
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
    if (testing || save.isPending) return;
    const entries = add();
    if (!entries) return;
    const request = ++probe.current;
    setTesting(true);
    try {
      if (entries.length === 0) {
        setCurrent(null);
        const outcome = await testCurrent.mutateAsync({ id: item.id }).catch((e: unknown) => ({
          results: [{ target: text.label, ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) }],
        }));
        if (request !== probe.current) return;
        setCurrent(outcome.results.map((r) => ({ target: r.target, result: { ok: r.ok, latencyMs: r.latencyMs, message: r.message } })));
        return;
      }
      const tested = await Promise.all(
        entries.map(async (entry): Promise<[string, CheckResult]> => {
          try {
            const r = await testRpc.mutateAsync({ chain, url: entry.url });
            return [entry.id, { ok: r.ok, latencyMs: r.latencyMs, block: r.blockHeight, message: r.error }];
          } catch (e) {
            return [entry.id, { ok: false, latencyMs: null, message: e instanceof Error ? e.message : String(e) }];
          }
        }),
      );
      if (request === probe.current) setResults(Object.fromEntries(tested));
    } finally {
      if (request === probe.current) {
        testRpc.reset();
        testCurrent.reset();
        setTesting(false);
      }
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (save.isPending || testing) return;
    const entries = add();
    if (!entries) return;
    if (!listChanged(savedUrls, entries)) return close();
    setFailure(null);
    try {
      await save.mutateAsync(
        saveBody(
          item.id,
          entries.map((entry) => entry.url),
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

  const testingCurrent = !typed && list.length === 0;
  const unavailable = loading || failed || (testingCurrent && (item.source === "none" || item.source === "panel"));
  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      {...CONNECTION_MODAL}
      figure={<TestedMascot testing={testing} typed={typed} current={current} list={list} results={results} />}
      title={text.label}
      description={text.purpose}
      footer={
        <ConnectionActions
          label={t(testingCurrent ? "settings.connections.rpcDialog.testCurrent" : "settings.connections.rpcDialog.testAll")}
          onTest={runTest}
          testing={testing}
          disabled={save.isPending || unavailable}
        >
          <Button type="button" variant="ghost" className="text-muted-foreground" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} loading={save.isPending} disabled={loading || failed || testing || (!changed && !typed)}>
            {t("settings.connections.save")}
          </Button>
        </ConnectionActions>
      }
    >
      {loading ? (
        <Skeleton className="h-40 w-full rounded-xl" role="status" aria-label={t("settings.connections.loading")} />
      ) : failed ? (
        <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
      ) : (
        <form id={formId} onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <section aria-label={t("settings.connections.rpcDialog.listLabel")} aria-busy={testing}>
            {list.length > 0 ? (
              <ol ref={listRef} tabIndex={-1} className="flex flex-col gap-3 outline-none">
                {list.map((entry, i) => {
                  const masked = maskRpcUrl(entry.url);
                  const name = `${i + 1}. ${masked}`;
                  return (
                    <li key={entry.id} className="flex flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium">
                          {i + 1} · {t(i === 0 ? "settings.connections.rpcDialog.primary" : "settings.connections.rpcDialog.backup")}
                        </span>
                        <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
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
                      <EndpointLine address={shown.has(entry.id) ? entry.url : masked} result={results[entry.id]} chainName={text.chain} />
                    </li>
                  );
                })}
              </ol>
            ) : (
              <FallbackEndpoints item={item} current={current} chainName={text.chain} emptyRef={emptyRef} />
            )}
          </section>

          <RpcInput draft={draft} error={error} onChange={changeDraft} onAdd={add} />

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
    <div className="flex flex-col gap-1.5 text-sm">
      <p ref={emptyRef} tabIndex={-1} className="font-medium outline-none [overflow-wrap:anywhere]">
        {fallback}
      </p>
      {item.source !== "panel" && item.values.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {(current ?? item.values.map((v) => ({ target: v, result: null }))).map((c, i) => (
            <li key={i}>
              <EndpointLine address={maskRpcUrl(c.target)} result={c.result} chainName={chainName} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EndpointLine({ address, result, chainName }: { address: string; result: CheckResult | null | undefined; chainName: string | null }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="min-w-0 font-mono text-sm text-muted-foreground [overflow-wrap:anywhere]">{address}</span>
      <span role="status" className="min-w-0">
        <CheckLine result={result ?? null} chainName={chainName ?? undefined} />
      </span>
    </div>
  );
}
