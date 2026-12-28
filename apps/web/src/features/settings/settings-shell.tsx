import { Suspense, useCallback, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { LoadingRows } from "@/components/common/states";
import { UnsavedChangesProvider } from "./leave-guard";
import { legacyTarget } from "./settings-map";
import { SettingsSearch, useSearchShortcut } from "./settings-search";
import { SettingsSidebar } from "./settings-sidebar";

interface ShellContext {
  openSearch: () => void;
}

/**
 * The frame of every settings page: on a wide screen the sidebar with all pages, on a narrow one nothing but the page (the
 * index at `/settings` is the way around). It holds the one leave guard, so the sidebar, the search and any link ask before
 * unsaved values are dropped, and it sends an address from before the redesign to where that setting lives now.
 */
export default function SettingsShell() {
  const { pathname, search, hash, state } = useLocation();
  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => setSearching(true), []);
  useSearchShortcut(() => setSearching((value) => !value));
  const moved = legacyTarget(pathname, search, hash);
  if (moved) return <Navigate to={moved} state={state} replace />;
  return (
    <UnsavedChangesProvider>
      <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-x-10 lg:-mt-10 lg:-mb-16 lg:grid-cols-[15.25rem_minmax(0,1fr)] xl:gap-x-12">
        <SettingsSidebar onSearch={openSearch} />
        <div className="min-w-0 lg:pt-10 lg:pb-16">
          <Suspense fallback={<LoadingRows rows={6} />}>
            <Outlet context={{ openSearch } satisfies ShellContext} />
          </Suspense>
        </div>
      </div>
      <SettingsSearch open={searching} onOpenChange={setSearching} />
    </UnsavedChangesProvider>
  );
}

export type { ShellContext };
