import type { ComponentType, ReactNode, SVGProps } from "react";
import { InboxIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Notice } from "./notice";

export function EmptyState({
  icon: Icon = InboxIcon,
  title,
  description,
  action,
  className,
}: {
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return <Notice icon={Icon} title={title} detail={description} actions={action} className={className} />;
}

export function ErrorState({ error, onRetry, title, className }: { error: unknown; onRetry?: () => void; title?: string; className?: string }) {
  const t = useT();
  const message = error instanceof ApiError || error instanceof Error ? error.message : t("common.unknownError");
  return (
    <Notice
      role="alert"
      tone="danger"
      icon={TriangleAlertIcon}
      className={className}
      title={title ?? t("common.couldNotLoad")}
      detail={message}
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
