import { ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useT } from "@/lib/i18n";
import type { ApiKeyScope } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SCOPES } from "./scope-badge";

/**
 * What a level may do and, set apart, what it means for the money: said before the key exists. Admin and Full are warned about,
 * with what they never may.
 */
export function ScopeRights({ scope }: { scope: ApiKeyScope }) {
  const t = useT();
  const s = SCOPES.find((x) => x.value === scope) ?? SCOPES[0]!;
  const Icon = s.never ? ShieldAlertIcon : ShieldCheckIcon;
  return (
    <span className="flex flex-col gap-2 text-sm">
      <span className="text-balance text-muted-foreground">{t(s.can)}</span>
      <span className={cn("flex items-start gap-2.5 rounded-lg px-3 py-2 text-left", s.never ? "bg-danger-soft" : "bg-muted/60")}>
        <Icon className={cn("mt-0.5 size-4 shrink-0", s.never ? "text-danger" : "text-muted-foreground")} aria-hidden="true" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cn("font-medium", s.never && "text-danger")}>
            {t(scope === "full" ? "settings.keys.warnFull" : scope === "admin" ? "settings.keys.warnAdmin" : "settings.keys.warnNone")}
          </span>
          {s.never && <span className="text-foreground">{t(s.never)}</span>}
        </span>
      </span>
    </span>
  );
}

/**
 * The choice of a key's level, with what the chosen one may do. The texts of all levels share one place, as tall as the
 * longest, so switching never resizes what holds it. `id` tells apart two forms on one page.
 */
export function ScopeField({ id, scope, onChange }: { id: string; scope: ApiKeyScope; onChange: (scope: ApiKeyScope) => void }) {
  const t = useT();
  return (
    <Field className="items-center gap-3 text-center">
      <FieldLabel id={`${id}-label`} className="sr-only">
        {t("settings.keys.access")}
      </FieldLabel>
      <SegmentedControl
        aria-labelledby={`${id}-label`}
        value={scope}
        onValueChange={(v) => onChange(v as ApiKeyScope)}
        size="xl"
        width="full"
        className="max-sm:-mx-2 max-sm:w-[calc(100%+1rem)]! max-sm:max-w-none! sm:w-fit!"
      >
        {SCOPES.map((s) => (
          <SegmentedControlItem key={s.value} value={s.value} className="max-sm:text-xs">
            <s.icon aria-hidden="true" className="max-sm:hidden" />
            {t(s.label)}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <div aria-live="polite" className="grid *:col-start-1 *:row-start-1">
        {SCOPES.map((s) => (
          <div key={s.value} data-scope-text={s.value} className={cn(s.value !== scope && "invisible")}>
            <ScopeRights scope={s.value} />
          </div>
        ))}
      </div>
    </Field>
  );
}
