import type { ReactNode } from "react";
import { RefreshCwIcon, SearchXIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCalmMood } from "@/hooks/use-calm-mood";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Mascot } from "./mascot";
import type { Figure } from "./mascot-play";
import { useHeadFigure, useTakesStage } from "./mascot-stage";
import { Notice } from "./notice";

/** The only thing on a page, in its middle: the mascot, what is the matter, and the one thing to do. */
function PageState({ mood, title, detail, action, role }: { mood: Figure; title: ReactNode; detail?: ReactNode; action?: ReactNode; role?: "alert" }) {
  useTakesStage();
  return (
    <div role={role} className="mx-auto flex w-full max-w-[420px] flex-col items-center gap-3 py-8 text-center sm:py-16">
      <Mascot mood={mood} live="once" className="size-26" />
      <div className="flex max-w-full flex-col gap-1.5">
        <h2 className="text-xl leading-snug font-semibold tracking-tight text-balance">{title}</h2>
        {detail && <p className="text-sm text-balance text-muted-foreground wrap-anywhere">{detail}</p>}
      </div>
      {action}
    </div>
  );
}

/** A page with nothing on it yet. Without a `mood`, the mascot waits for the owner until a strategy is on, then for the engine. */
export function EmptyPage({ mood, title, description, action }: { mood?: Figure; title: string; description?: ReactNode; action?: ReactNode }) {
  const calm = useCalmMood();
  return <PageState mood={mood ?? calm} title={title} detail={description} action={action} />;
}

/** A page whose data could not be loaded. */
export function ErrorPage({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const t = useT();
  return (
    <PageState
      role="alert"
      mood="away"
      title={
        <>
          <TriangleAlertIcon className="mr-2 inline size-5 align-[-0.15em] text-danger" aria-hidden="true" />
          {t("common.couldNotLoad")}
        </>
      }
      detail={useErrorText(error)}
      action={
        <Button variant="outline" onClick={onRetry}>
          <RefreshCwIcon data-icon="inline-start" />
          {t("common.tryAgain")}
        </Button>
      }
    />
  );
}

function useErrorText(error: unknown): string {
  const t = useT();
  return error instanceof ApiError || error instanceof Error ? error.message : t("common.unknownError");
}

/** Nothing that matches a filter or a search: the mascot looked, the one in the page's head where there is one. */
export function EmptyState({ title, description, action, className }: { title: string; description?: ReactNode; action?: ReactNode; className?: string }) {
  const above = useHeadFigure();
  return (
    <Notice
      icon={SearchXIcon}
      figure={above ? undefined : <Mascot mood="look" live="once" className="-my-1 size-16" />}
      title={title}
      detail={description}
      actions={action}
      className={className}
    />
  );
}

export function ErrorState({ error, onRetry, title, className }: { error: unknown; onRetry?: () => void; title?: string; className?: string }) {
  const t = useT();
  return (
    <Notice
      role="alert"
      tone="danger"
      icon={TriangleAlertIcon}
      className={className}
      title={title ?? t("common.couldNotLoad")}
      detail={useErrorText(error)}
      actions={
        onRetry && (
          <Button variant="ghost" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" />
            {t("common.tryAgain")}
          </Button>
        )
      }
    />
  );
}

/** A request that failed beside content that stays: what couldn't be read, and "Try again". */
export function RetryLine({ text, onRetry, className }: { text: string; onRetry: () => void; className?: string }) {
  const t = useT();
  return (
    <p role="alert" className={cn("flex flex-wrap items-center gap-x-2 text-xs text-warning", className)}>
      {text}
      <Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={onRetry}>
        {t("common.tryAgain")}
      </Button>
    </p>
  );
}

/** Skeleton rows for tables and lists while data loads. */
export function LoadingRows({ rows = 6, className }: { rows?: number; className?: string }) {
  const t = useT();
  return (
    <div className={cn("flex flex-col gap-2", className)} role="status" aria-label={t("common.loading")}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  );
}
