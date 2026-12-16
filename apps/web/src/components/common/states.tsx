import type { ComponentType, ReactNode, SVGProps } from "react";
import { InboxIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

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
  return (
    // A page-level empty state: a fixed, modest box in the page column, not the whole height of the screen.
    <Empty className={cn("min-h-80 flex-none border", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

export function ErrorState({ error, onRetry, title, className }: { error: unknown; onRetry?: () => void; title?: string; className?: string }) {
  const t = useT();
  const message = error instanceof ApiError || error instanceof Error ? error.message : t("common.unknownError");
  return (
    <Empty className={cn("flex-none border", className)} role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-danger-soft text-danger">
          <TriangleAlertIcon />
        </EmptyMedia>
        <EmptyTitle>{title ?? t("common.couldNotLoad")}</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      {onRetry && (
        <EmptyContent>
          <Button variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" />
            {t("common.tryAgain")}
          </Button>
        </EmptyContent>
      )}
    </Empty>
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
