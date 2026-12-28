import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { EyeIcon, GlobeIcon, SendIcon, ShieldAlertIcon, SlidersHorizontalIcon, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useT, type MessageKey } from "@/lib/i18n";
import type { ApiKeyScope } from "@/lib/types";

export const SCOPES: { value: ApiKeyScope; label: MessageKey; can: MessageKey; icon: LucideIcon; never?: MessageKey }[] = [
  { value: "read", label: "settings.keys.scopeRead", can: "settings.keys.canRead", icon: EyeIcon },
  { value: "control", label: "settings.keys.scopeControl", can: "settings.keys.canControl", icon: SlidersHorizontalIcon },
  { value: "admin", label: "settings.keys.scopeAdmin", can: "settings.keys.canAdmin", icon: ShieldAlertIcon, never: "settings.keys.neverAdmin" },
  { value: "full", label: "settings.keys.scopeFull", can: "settings.keys.canFull", icon: SendIcon, never: "settings.keys.neverFull" },
];

const VARIANT = { read: "neutral", control: "warning", admin: "danger", full: "danger" } as const;

/** What an API key may do, as a coloured badge: grey reads, amber changes how strategies run, red configures (and, with Full, sends). */
export function ScopeBadge({ scope, compact }: { scope: ApiKeyScope; compact?: boolean }) {
  const t = useT();
  const s = SCOPES.find((x) => x.value === scope) ?? SCOPES[0]!;
  const Icon = s.icon;
  if (compact) return <AccessIcon icon={Icon} variant={VARIANT[scope]} label={t(s.label)} detail={t(s.can)} />;
  return (
    <Badge variant={VARIANT[scope]}>
      <Icon aria-hidden="true" />
      {t(s.label)}
    </Badge>
  );
}

/** A key that works from anywhere, not only at home. */
export function InternetBadge({ compact }: { compact?: boolean } = {}) {
  const t = useT();
  if (compact) return <AccessIcon icon={GlobeIcon} variant="neutral" label={t("settings.keys.internet")} />;
  return (
    <Badge variant="neutral">
      <GlobeIcon aria-hidden="true" />
      {t("settings.keys.internet")}
    </Badge>
  );
}

function AccessIcon({ icon: Icon, label, detail, variant }: { icon: LucideIcon; label: string; detail?: string; variant: "danger" | "warning" | "neutral" }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Badge variant={variant} className="size-5.5 justify-center rounded-md p-0 pointer-coarse:w-auto pointer-coarse:px-2 [&>svg]:size-3.5!">
            <Icon aria-hidden="true" />
            <span className="sr-only pointer-coarse:not-sr-only">{label}</span>
          </Badge>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-56 flex-col items-start gap-0.5">
        <strong>{label}</strong>
        {detail && <p>{detail}</p>}
      </TooltipContent>
    </Tooltip>
  );
}
