import { SettingsIcon } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const LABEL = {
  explorers: "settings.sources.gear.explorers",
  checkers: "settings.sources.gear.checkers",
  rpc: "settings.sources.gear.rpc",
} as const satisfies Record<string, MessageKey>;

/** A tiny gear beside an explorer or check link: opens that part of Settings › Data sources. */
export function SourcesGear({ section, className }: { section: keyof typeof LABEL; className?: string }) {
  const t = useT();
  const label = t(LABEL[section]);
  return (
    <Button asChild variant="ghost" size="icon-xs" className={cn("text-muted-foreground", className)}>
      <Link to={`/settings/sources#${section}`} aria-label={label} title={label}>
        <SettingsIcon />
      </Link>
    </Button>
  );
}
