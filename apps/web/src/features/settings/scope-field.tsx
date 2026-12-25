import { ShieldAlertIcon } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";
import type { ApiKeyScope } from "@/lib/types";
import { SCOPES } from "./scope-badge";

/** What a level may do, and (for Admin and Full) what it never may: said before the key exists. */
export function ScopeRights({ scope }: { scope: ApiKeyScope }) {
  const t = useT();
  const s = SCOPES.find((x) => x.value === scope) ?? SCOPES[0]!;
  return (
    <span className="flex flex-col gap-1.5 text-sm">
      <span className="text-muted-foreground">{t(s.can)}</span>
      {s.never && (
        <span className="flex items-start gap-2 text-foreground/80">
          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
          <span>{t(s.never)}</span>
        </span>
      )}
    </span>
  );
}

/** The choice of a key's level, with what the chosen one may do. `id` tells apart two forms on one page. */
export function ScopeField({ id, scope, onChange }: { id: string; scope: ApiKeyScope; onChange: (scope: ApiKeyScope) => void }) {
  const t = useT();
  return (
    <Field>
      <FieldLabel id={`${id}-label`}>{t("settings.keys.access")}</FieldLabel>
      <SegmentedControl
        aria-labelledby={`${id}-label`}
        value={scope}
        onValueChange={(v) => onChange(v as ApiKeyScope)}
        width="full"
        className="max-[26rem]:grid max-[26rem]:grid-cols-2 sm:w-fit"
      >
        {SCOPES.map((s) => (
          <SegmentedControlItem key={s.value} value={s.value}>
            <s.icon aria-hidden="true" className="max-sm:hidden" />
            {t(s.label)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <div aria-live="polite">
        <ScopeRights scope={scope} />
      </div>
    </Field>
  );
}
