import { useId, useState, type ReactNode } from "react";
import { ActivityIcon, CircleHelpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";

export const CONNECTION_MODAL = {
  size: "md",
  contentClassName: "sm:max-w-lg",
  headerClassName: "border-b-0 pt-4 pb-2 [&_h2]:leading-snug",
  bodyClassName: "px-4 pt-2 pb-0.5 sm:px-5",
  footerClassName: "flex-row justify-between gap-x-3 gap-y-1 border-0 bg-transparent pt-2 sm:px-5 sm:pt-3",
} as const;

export function ConnectionActions({
  onTest,
  label,
  testing,
  disabled,
  result,
  children,
}: {
  onTest: () => void;
  label: string;
  testing: boolean;
  disabled: boolean;
  result?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2.5 max-sm:basis-full">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-control-dense gap-1.5 rounded-lg border-foreground/15 bg-foreground/[0.03] px-2.5 text-muted-foreground hover:border-foreground/25 hover:bg-foreground/[0.07] disabled:opacity-70"
          loading={testing}
          disabled={disabled}
          onClick={onTest}
        >
          <ActivityIcon className="size-3.5" strokeWidth={1.6} aria-hidden="true" />
          {label}
        </Button>
        {result}
      </div>
      <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>button]:flex-1">{children}</div>
    </>
  );
}

export function ConnectionLabel({ fieldId, label, guide, children }: { fieldId: string; label: string; guide: ReactNode; children?: ReactNode }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const guideId = useId();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center">
          <label htmlFor={fieldId} className="text-sm font-medium">
            {label}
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
        {children}
      </div>
      <div id={guideId} hidden={!expanded} className="text-sm text-muted-foreground">
        {guide}
      </div>
    </>
  );
}
