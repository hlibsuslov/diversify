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
export function ScopeBadge({ scope }: { scope: ApiKeyScope }) {
  const t = useT();
  const s = SCOPES.find((x) => x.value === scope) ?? SCOPES[0]!;
  const Icon = s.icon;
  return (
    <Badge variant={VARIANT[scope]}>
      <Icon aria-hidden="true" />
      {t(s.label)}
    </Badge>
  );
}

/** A key that works from anywhere, not only at home. */
export function InternetBadge() {
  const t = useT();
  return (
    <Badge variant="neutral">
      <GlobeIcon aria-hidden="true" />
      {t("settings.keys.internet")}
    </Badge>
  );
}
