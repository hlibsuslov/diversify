import { useId, useRef, useState } from "react";
import { LinkIcon, PlusIcon } from "lucide-react";
import { HelpLink } from "@/features/help/help-link";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ConnectionLabel } from "./connection-dialog";
import { MAX_RPC, splitLines, type DraftError } from "./connections-model";
import { CONNECTION_FIELD, INSIDE, PasteButton } from "./secret-input";

/** One URL per line. The action stays beside the first line as the field grows. */
export function RpcInput({ draft, error, onChange, onAdd }: { draft: string; error: DraftError | null; onChange: (value: string) => void; onAdd: () => void }) {
  const t = useT();
  const fieldId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [pasteFailed, setPasteFailed] = useState(false);
  function change(value: string) {
    setPasteFailed(false);
    onChange(value);
  }
  const help = t("settings.connections.rpcDialog.addHelp", { max: MAX_RPC });
  return (
    <div className="flex flex-col gap-2">
      <ConnectionLabel
        fieldId={fieldId}
        label={t("settings.connections.rpcDialog.addLabel")}
        guide={
          <div className="flex flex-col gap-1.5">
            {t("settings.connections.rpcDialog.guide")}
            <HelpLink topic="rpc" label="help.learnMore" />
          </div>
        }
      >
        <span id={`${fieldId}-help`} className="text-xs text-muted-foreground">
          {help}
        </span>
      </ConnectionLabel>
      <div className={cn(CONNECTION_FIELD, "min-h-control-form items-start")}>
        <LinkIcon className="mt-3 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <textarea
          ref={field}
          id={fieldId}
          name="rpc-endpoints"
          value={draft}
          onChange={(e) => change(e.target.value)}
          placeholder={t("settings.connections.rpcDialog.addPlaceholder")}
          rows={Math.min(Math.max(splitLines(draft).length, 1), MAX_RPC)}
          className="field-sizing-content max-h-56 min-w-0 flex-1 resize-none bg-transparent py-2.5 font-mono text-base leading-5 outline-none placeholder:text-muted-foreground md:text-sm"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          aria-invalid={error !== null || undefined}
          aria-describedby={`${fieldId}-help${error || pasteFailed ? " " + fieldId + "-error" : ""}`}
        />
        {draft.trim() ? (
          <button
            type="button"
            className={cn(INSIDE, "mt-0.5 h-9 gap-1.5 text-sm text-link")}
            onClick={() => {
              onAdd();
              field.current?.focus();
            }}
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
            {t("settings.connections.rpcDialog.add")}
          </button>
        ) : (
          <PasteButton
            className="mt-0.5 h-9 gap-1.5 text-sm"
            onPaste={(value) => {
              change(value);
              field.current?.focus();
            }}
            onFailure={() => {
              setPasteFailed(true);
              field.current?.focus();
            }}
          />
        )}
      </div>
      {(error || pasteFailed) && (
        <p role="alert" id={`${fieldId}-error`} className="text-xs text-destructive">
          {error ? t(`settings.connections.${error}`, { max: MAX_RPC }) : t("settings.connections.rpcDialog.pasteFailed")}
        </p>
      )}
    </div>
  );
}
