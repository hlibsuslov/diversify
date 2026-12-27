import { useRef, useState } from "react";
import { PlusIcon, RotateCcwIcon, SearchIcon, SlidersHorizontalIcon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import { CustomizeCanvas } from "./customize-canvas";
import {
  applyChange,
  DEFAULT_LAYOUT,
  isDirty,
  sameLayout,
  saveLayout,
  showWidget,
  startSession,
  undoChange,
  useHomeLayoutState,
  WIDGET_IDS,
  type HomeLayout,
  type LayoutSession,
  type WidgetId,
} from "./layout";
import { WIDGETS } from "./widgets";

/**
 * Arrange Home on a copy: move, resize, hide and add blocks, take steps back with Undo, and only Done saves. Closing
 * with changes asks whether to save them. The previews are schematic and never fetch data or execute actions.
 */
function CustomizeDialog({ session, onSession, onClose }: { session: LayoutSession; onSession: (next: LayoutSession) => void; onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLElement>(null);
  const { draft } = session;
  const shown = new Set(draft.items.map((x) => x.id));
  const hidden = WIDGET_IDS.filter((id) => !shown.has(id));
  const nameOf = (id: WidgetId) => t(`home.widget.${id}.name`);
  const descriptionOf = (id: WidgetId) => t(`home.widget.${id}.desc`);
  const term = query.trim().toLocaleLowerCase();
  const available = hidden.filter((id) => `${nameOf(id)} ${descriptionOf(id)}`.toLocaleLowerCase().includes(term));

  // A new text each time, even when it repeats, so screen readers say it again.
  const announce = (text: string) => setNote((prev) => (prev === text ? `${text} ` : text));
  const change = (next: HomeLayout) => onSession(applyChange(session, next));

  function add(id: WidgetId) {
    change(showWidget(draft, id));
    announce(t("home.customize.added", { name: nameOf(id) }));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tile="${id}"] [data-act="grip"]`)?.focus());
  }

  function focusLibrary(id: WidgetId) {
    requestAnimationFrame(() => {
      const addButton = library.current?.querySelector<HTMLButtonElement>(`[data-avail="${id}"] button`);
      (addButton ?? search.current)?.focus();
    });
  }

  function save() {
    if (isDirty(session) && !saveLayout(session.draft)) toast.warning(t("home.customize.storageFailed"));
    onClose();
  }

  const requestClose = () => (isDirty(session) ? setAsking(true) : onClose());

  return (
    <>
      <Modal
        open
        onOpenChange={(open) => !open && requestClose()}
        // Every change is one more thing it puts in its place.
        figure={<Mascot mood="sign" live="once" take={session.past.length} className="size-14" />}
        title={t("home.customize.title")}
        description={t("home.customize.description")}
        size="xl"
        contentClassName="sm:max-w-6xl sm:rounded-3xl"
        headerClassName="border-0 max-sm:[&_[data-slot=dialog-description]]:text-xs"
        bodyClassName="p-0 [overflow-anchor:none] sm:basis-[min(72dvh,40rem)] md:overflow-hidden"
        footerClassName="border-0 gap-1.5 bg-transparent px-3 py-2.5 max-sm:flex-row max-sm:justify-between sm:px-5"
        footer={
          <>
            <div className="flex min-w-0 flex-1 flex-wrap gap-1 sm:mr-auto">
              <Button
                variant="ghost"
                className="max-sm:w-11 max-sm:px-0!"
                title={t("home.customize.reset")}
                disabled={sameLayout(draft, DEFAULT_LAYOUT)}
                onClick={() => {
                  change(DEFAULT_LAYOUT);
                  announce(t("home.customize.resetDone"));
                }}
              >
                <RotateCcwIcon data-icon="inline-start" />
                <span className="max-sm:sr-only">{t("home.customize.reset")}</span>
              </Button>
              <Button
                variant="ghost"
                className="max-sm:px-2!"
                disabled={session.past.length === 0}
                onClick={() => {
                  onSession(undoChange(session));
                  announce(t("home.customize.undone"));
                }}
              >
                <Undo2Icon data-icon="inline-start" />
                {t("home.customize.undo")}
              </Button>
            </div>
            <div className="shrink-0">
              <Button className="max-sm:px-3!" onClick={save}>
                {t("home.customize.done")}
              </Button>
            </div>
          </>
        }
      >
        <div className="grid min-h-full items-start md:h-full md:grid-cols-[minmax(0,1fr)_minmax(17rem,36%)] md:grid-rows-[minmax(0,1fr)]">
          <p role="status" className="sr-only">
            {note}
          </p>

          <section
            data-customize-pane
            aria-labelledby="customize-shown"
            className="@container flex min-w-0 flex-col gap-3 bg-muted/50 p-4 md:h-full md:overflow-y-auto md:px-5 md:[overflow-anchor:none]"
          >
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
              <h3 id="customize-shown" className="text-base font-semibold">
                {t("home.customize.shown")}
              </h3>
              <p className="hidden text-sm text-muted-foreground md:block">{t("home.customize.howToMove")}</p>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto text-link md:hidden"
                onClick={() => {
                  library.current?.focus({ preventScroll: true });
                  library.current?.scrollIntoView({ block: "start" });
                }}
              >
                <PlusIcon data-icon="inline-start" />
                {t("home.customize.available")}
              </Button>
            </div>
            {draft.items.length === 0 ? (
              <p className="py-5 text-sm text-muted-foreground">{t("home.customize.noneShown")}</p>
            ) : (
              <CustomizeCanvas layout={draft} onChange={change} announce={announce} focusLibrary={focusLibrary} />
            )}
          </section>

          <section
            ref={library}
            tabIndex={-1}
            aria-labelledby="customize-available"
            className="flex min-w-0 flex-col gap-3 p-4 outline-none md:h-full md:overflow-y-auto md:px-5"
          >
            <h3 id="customize-available" className="text-base font-semibold">
              {t("home.customize.available")} <span className="ml-1 text-sm font-normal text-muted-foreground">{available.length}</span>
            </h3>
            <div className="relative">
              <SearchIcon aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={search}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
                placeholder={t("home.customize.search")}
                aria-label={t("home.customize.search")}
                className="border-0 bg-muted/60 pl-8 shadow-none"
              />
            </div>
            {available.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t(hidden.length ? "home.customize.noMatches" : "home.customize.allShown")}</p>
            ) : (
              <ul className="grid grid-cols-2 gap-2.5">
                {available.map((id) => {
                  const Icon = WIDGETS[id].icon;
                  return (
                    <li key={id} data-avail={id} className="min-w-0">
                      <button
                        type="button"
                        aria-label={t("home.customize.add", { name: nameOf(id) })}
                        aria-describedby={`desc-${id}`}
                        onClick={() => add(id)}
                        className="group flex h-full w-full flex-col items-start gap-1 rounded-2xl bg-muted/50 px-3 py-2.5 text-left transition-colors outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="mb-1 flex w-full items-center justify-between">
                          <Icon aria-hidden="true" className="size-5 text-link" />
                          <span className="grid size-6 place-items-center rounded-full bg-card text-muted-foreground group-hover:bg-primary group-hover:text-primary-foreground">
                            <PlusIcon aria-hidden="true" className="size-4" />
                          </span>
                        </span>
                        <span className="font-semibold leading-snug wrap-anywhere">{nameOf(id)}</span>
                        <span id={`desc-${id}`} className="text-xs leading-snug text-muted-foreground">
                          {descriptionOf(id)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </Modal>

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        figure="guest"
        title={t("home.customize.unsavedTitle")}
        description={t("home.customize.unsavedDesc")}
        cancelLabel={t("home.customize.keepEditing")}
        confirmLabel={t("home.customize.save")}
        onConfirm={save}
        secondaryAction={{ label: t("home.customize.discard"), onClick: onClose }}
      />
    </>
  );
}

/** The Customize button for Home and the dialog it opens on a snapshot of the saved layout. */
export function CustomizeHome() {
  const t = useT();
  const saved = useHomeLayoutState();
  const [session, setSession] = useState<LayoutSession | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  // The dialog has no Radix trigger, so give focus back to the button that opened it.
  const close = () => {
    setSession(null);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <>
      <Button ref={opener} variant="ghost" size="lg" className="text-muted-foreground hover:text-foreground" onClick={() => setSession(startSession(saved))}>
        <SlidersHorizontalIcon data-icon="inline-start" />
        {t("home.customize.button")}
      </Button>
      {session && <CustomizeDialog session={session} onSession={setSession} onClose={close} />}
    </>
  );
}
