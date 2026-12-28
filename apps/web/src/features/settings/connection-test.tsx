import type { Mood } from "@diversify/shared/mascot";
import { CheckCircle2Icon, CircleDashedIcon, XCircleIcon } from "lucide-react";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { testOutcome } from "./connections-model";

/** One check of one endpoint or key, as the server answered it. Never holds the tested value. */
export interface CheckResult {
  ok: boolean;
  latencyMs: number | null;
  /** Latest block, for an RPC probe that reached the chain. */
  block?: string | null;
  /** The server's message on failure: already free of keys (redacted there), shown only when nothing better fits. */
  message?: string | null;
}

/** The result of a check in words, with an icon that repeats it: never colour alone. */
/** What the mascot does over a key that is typed and tested. */
export function testMood(testing: boolean, result: CheckResult | null, typed: boolean): Mood {
  if (testing) return "check";
  if (result) return result.ok ? "glad" : "sad";
  return typed ? "shy" : "rest";
}

/** Several tested at once: the one that failed stands for all. What is `typed` now may hold a key, whatever was tested before. */
export function outcomeOf(results: (CheckResult | undefined)[], typed: boolean): CheckResult | null {
  if (typed) return null;
  return results.find((r) => r && !r.ok) ?? results.find((r) => r) ?? null;
}

export function CheckLine({ result, chainName }: { result: CheckResult | null; chainName?: string }) {
  const t = useT();
  if (!result)
    return (
      <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <CircleDashedIcon className="size-3.5 shrink-0" aria-hidden="true" />
        {t("settings.connections.notTested")}
      </span>
    );
  const outcome = testOutcome(result.ok, result.message);
  const text =
    outcome === "ok"
      ? t("settings.connections.latency", { ms: result.latencyMs ?? 0 })
      : outcome === "wrongNetwork"
        ? t("settings.connections.outcome.wrongNetwork", { chain: chainName ?? "" })
        : outcome === "failed"
          ? t("settings.connections.outcome.failed", { message: serverText(result.message ?? "") })
          : t(`settings.connections.outcome.${outcome}`);
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-sm">
      {result.ok ? (
        <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
      ) : (
        <XCircleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
      )}
      <span
        className={result.ok ? "text-muted-foreground tabular-nums" : "text-destructive [overflow-wrap:anywhere]"}
        title={result.block ? t("settings.connections.block", { block: Number(result.block).toLocaleString() }) : undefined}
      >
        {result.ok && <span className="sr-only">{t("settings.connections.works")} </span>}
        {text}
      </span>
    </span>
  );
}
