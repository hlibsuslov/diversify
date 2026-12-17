import type { ComponentType, ReactNode, SVGProps } from "react";
import { SettingsIcon } from "@/features/settings/settings-section";
import { cn } from "@/lib/utils";

/**
 * One line of the security page: an icon tile, the name with its status in words, what it means, and the actions that
 * belong to it. On a narrow screen the actions drop under the text, lined up with it, so they stay next to their row.
 */
export function SecurityRow({
  icon,
  title,
  status,
  help,
  tone,
  className,
  children,
}: {
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  title: ReactNode;
  status?: ReactNode;
  help?: ReactNode;
  tone?: "danger" | undefined;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <li className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4 sm:px-5", className)}>
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <SettingsIcon icon={icon} tone={tone} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium break-words">
            {title}
            {status}
          </p>
          {help && <div className="flex flex-col gap-1 text-sm text-muted-foreground">{help}</div>}
        </div>
      </div>
      {children && <div className="flex w-full flex-wrap items-center gap-2 pl-12 sm:w-auto sm:shrink-0 sm:justify-end sm:pl-0">{children}</div>}
    </li>
  );
}
