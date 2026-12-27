import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useT } from "@/lib/i18n";
import { leaveTarget } from "./settings-model";

type Report = (id: string, dirty: boolean) => void;
const UnsavedContext = createContext<Report | null>(null);
/** Opens an in-app address, asking first while a form on the page has unsaved changes. */
const LeaveContext = createContext<((to: string) => void) | null>(null);

/** Guards holding unsaved changes right now, so an action outside the page (sign out, lock the vault) can ask first. */
let guardsWithChanges = 0;
export const hasUnsavedChanges = () => guardsWithChanges > 0;

/** Tells the settings page that this form has unsaved changes, so leaving it asks first. A no-op outside a settings page. */
export function useUnsavedChanges(dirty: boolean) {
  const id = useId();
  const report = useContext(UnsavedContext);
  useEffect(() => {
    report?.(id, dirty);
    return () => report?.(id, false);
  }, [id, dirty, report]);
}

/**
 * Navigation from code (the settings search, a keyboard shortcut): the same question a clicked link gets. Outside a guard it
 * is plain navigation.
 */
export function useGuardedNavigate(): (to: string) => void {
  const ask = useContext(LeaveContext);
  const navigate = useNavigate();
  return useCallback((to: string) => (ask ? ask(to) : void navigate(to)), [ask, navigate]);
}

/**
 * One guard for the whole of Settings (and one per strategy dialog). While any form on it has unsaved changes, an in-app link asks "leave without saving?" and
 * a reload or closing the tab gets the browser's own prompt. Settings here are money limits and keys: no draft is kept,
 * so the choice is to stay (and save) or to drop the changes. The browser's Back button is not intercepted (the app uses
 * a plain BrowserRouter, which has no blocker).
 */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const navigate = useNavigate();
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const [target, setTarget] = useState<string | null>(null);
  const report = useCallback<Report>(
    (id, isDirty) =>
      setDirty((prev) => {
        if (prev.has(id) === isDirty) return prev;
        const next = new Set(prev);
        if (isDirty) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const guarding = dirty.size > 0;
  const ask = useCallback(
    (to: string) => {
      const here = `${window.location.pathname}${window.location.search}`;
      if (guarding && to.split("#")[0] !== here) setTarget(to);
      else void navigate(to);
    },
    [guarding, navigate],
  );

  useEffect(() => {
    if (!guarding) return;
    guardsWithChanges++;
    const beforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture phase on the document runs before React's own listener on the root, so the router never sees the click.
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link) return;
      const to = leaveTarget({ href: link.href, target: link.target, download: link.hasAttribute("download") }, window.location.href);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(to);
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      guardsWithChanges--;
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [guarding]);

  return (
    <UnsavedContext.Provider value={report}>
      <LeaveContext.Provider value={ask}>{children}</LeaveContext.Provider>
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        figure="shrug"
        title={t("settings.save.leaveTitle")}
        description={t("settings.save.leaveDesc")}
        confirmLabel={t("settings.save.leaveConfirm")}
        cancelLabel={t("settings.save.stay")}
        variant="warning"
        onConfirm={() => {
          const to = target;
          setTarget(null);
          setDirty(new Set());
          if (to) void navigate(to);
        }}
      />
    </UnsavedContext.Provider>
  );
}
