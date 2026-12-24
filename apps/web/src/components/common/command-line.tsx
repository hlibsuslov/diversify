import { CopyButton } from "@/components/common/copy-button";
import { useT } from "@/lib/i18n";

/** One command to run, with its copy button: on one line where it fits, never cut. `label` says what it does to who can't see where it stands. */
export function CommandLine({ command, label }: { command: string; label?: string }) {
  const t = useT();
  return (
    <div className="flex min-h-control-form w-full items-center gap-2 rounded-lg border pl-3 text-left font-mono text-sm">
      <span className="text-muted-foreground select-none" aria-hidden="true">
        $
      </span>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset groups controls, this is one line of text. */}
      <code role="group" aria-label={label} className="min-w-0 flex-1 py-2 wrap-break-word" translate="no">
        {command}
      </code>
      <CopyButton value={command} label={t("common.copyCommand")} className="size-control-form" />
    </div>
  );
}
