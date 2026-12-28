import { useLocation } from "react-router";
import { ArrowUpRightIcon, CornerDownLeftIcon, XIcon } from "lucide-react";
import { DialogClose } from "@/components/ui/dialog";
import { useEffect, useMemo, useState } from "react";
import { Mascot } from "@/components/common/mascot";
import { Command, CommandKey, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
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
      const combo =
        (e.ctrlKey || e.metaKey) && (e.code === "KeyK" || e.key.toLowerCase() === "k") && !e.repeat && !document.querySelector("[role='alertdialog']");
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
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!open) setTyping(false);
  }, [open]);
  const { pathname } = useLocation();
  const local = (e: (typeof entries)[number]) => !typing && e.to.startsWith(pathname + "#");
  const item = (e: (typeof entries)[number]) => {
    const Icon = local(e) ? ArrowUpRightIcon : e.icon;
    return (
      <CommandItem
        className="min-h-11 cursor-pointer gap-3 px-3 py-2 sm:min-h-10 data-selected:bg-primary/10 [&>svg:last-child]:hidden"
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
        {e.page && !local(e) && <span className="max-w-[40%] truncate text-xs text-muted-foreground">{t(e.page)}</span>}
        <CommandKey aria-hidden="true" className="hidden sm:group-data-selected/command-item:inline-flex">
          <CornerDownLeftIcon className="size-3" />
        </CommandKey>
      </CommandItem>
    );
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.shell.search.placeholder")}
      description={t("settings.shell.search.shortcut")}
      className="h-[min(28rem,80dvh)]"
    >
      <Command
        vimBindings={false}
        loop
        className="min-h-0 p-0"
        filter={(_, typed, [own = "", words = "", page = ""] = []) =>
          own.toLowerCase() === typed.trim().toLowerCase() ? 1 : searchScore(typed, own, words, page) * 0.95
        }
      >
        <CommandInput palette onValueChange={(value) => setTyping(Boolean(value.trim()))} placeholder={t("settings.shell.search.placeholder")}>
          <DialogClose
            aria-label={t("common.close")}
            className="flex size-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:size-auto"
          >
            <CommandKey aria-hidden="true" className="hidden sm:inline-flex">
              Esc
            </CommandKey>
            <XIcon className="size-4 sm:hidden" aria-hidden="true" />
          </DialogClose>
        </CommandInput>
        <CommandList className="min-h-0 max-h-none flex-1 overflow-y-auto overscroll-contain p-1.5 [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2">
          <CommandEmpty className="flex flex-col items-center gap-2 pt-16 text-muted-foreground">
            <Mascot mood="look" live="once" className="size-18" />
            {t("settings.shell.search.empty")}
          </CommandEmpty>
          {!typing && <CommandGroup heading={t("settings.shell.rail")}>{entries.filter(local).map(item)}</CommandGroup>}
          <CommandGroup className={typing ? "" : "mt-1 border-t border-border/60 pt-2"} heading={t("settings.shell.search.pages")}>
            {entries.filter((e) => !e.page).map(item)}
          </CommandGroup>
          <CommandGroup className="mt-1 border-t border-border/60 pt-2 " heading={t("settings.shell.search.sections")}>
            {entries.filter((e) => e.page && !local(e)).map(item)}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
