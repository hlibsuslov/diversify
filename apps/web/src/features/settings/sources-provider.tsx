import { Fragment, type ReactNode } from "react";
import { setExplorerOverrides } from "@diversify/shared";
import { useSettings } from "@/hooks/use-settings";

/**
 * Applies the owner's explorers (Settings › Data sources) to every explorerUrl() call in the app without
 * editing the call sites. The registry is module-level, so what is already on screen is rebuilt when it
 * changes; with the built-in explorers (the usual case) nothing ever remounts.
 */
export function SourcesProvider({ children }: { children: ReactNode }) {
  const explorers = useSettings().data?.sources.explorers;
  // Idempotent, so safe during render: children below must see the new templates when they render.
  setExplorerOverrides(explorers);
  const key = explorers && Object.keys(explorers).length > 0 ? JSON.stringify(explorers) : "built-in";
  return <Fragment key={key}>{children}</Fragment>;
}
