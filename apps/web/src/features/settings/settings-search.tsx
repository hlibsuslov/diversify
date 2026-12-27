import { useEffect, useMemo } from "react";
import { Mascot } from "@/components/common/mascot";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { useT } from "@/lib/i18n";
import { useGuardedNavigate } from "./leave-guard";
import { searchEntries, searchScore } from "./settings-map";

/** True when a key press belongs to what has focus: a field, an editable text, or anything inside an open dialog or menu. */
function typingElsewhere(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return true;
  return Boolean(target.closest("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']"));
}

/** `/` opens the search unless something is being typed; Ctrl or Cmd with K opens it from anywhere on a settings page. */
export function useSearchShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey) return;
      const slash = e.key === "/" && !e.ctrlKey && !e.metaKey && !typingElsewhere(e.target);
      const combo = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !document.querySelector("[role='alertdialog']");
      if (!slash && !combo) return;
      e.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
}

/**
 * Search over every settings page and section, by its name in the current language and by other words for it (in both
 * languages). Choosing one opens it; with unsaved changes on the page the same question is asked as for a clicked link.
 */
export function SettingsSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const go = useGuardedNavigate();
  const entries = useMemo(() => searchEntries(), []);
  const item = (e: (typeof entries)[number]) => {
    const Icon = e.icon;
    return (
      <CommandItem
        key={e.to}
        value={e.to}
        keywords={[t(e.label), e.words, e.page ? t(e.page) : ""]}
        onSelect={() => {
          onOpenChange(false);
          go(e.to);
        }}
      >
        <Icon className="text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t(e.label)}</span>
        {e.page && <span className="shrink-0 pl-3 text-xs text-muted-foreground">{t(e.page)}</span>}
      </CommandItem>
    );
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.shell.search.placeholder")}
      description={t("settings.shell.search.shortcut")}
      className="sm:max-w-xl"
    >
      <Command filter={(_, typed, [own = "", words = "", page = ""] = []) => searchScore(typed, own, words, page)}>
        <CommandInput placeholder={t("settings.shell.search.placeholder")} />
        <CommandList className="max-h-[min(24rem,60dvh)]">
          <CommandEmpty className="flex flex-col items-center gap-2">
            <Mascot mood="look" live="once" className="size-18" />
            {t("settings.shell.search.empty")}
          </CommandEmpty>
          <CommandGroup heading={t("settings.shell.search.pages")}>{entries.filter((e) => !e.page).map(item)}</CommandGroup>
          <CommandGroup heading={t("settings.shell.search.sections")}>{entries.filter((e) => e.page).map(item)}</CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
