import { useRef, useState } from "react";
import { PlusIcon, RotateCcwIcon, SlidersHorizontalIcon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Modal } from "@/components/common/modal";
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
import { WidgetThumb } from "./widget-thumbs";

/**
 * Arrange Home on a copy: move, resize, hide and add blocks, take steps back with Undo, and only Done saves. Closing
 * with changes asks whether to save them. A spacious dialog rather than editing Home in place: the tiles show the
 * wide-screen arrangement at any window size, and nothing on Home fetches or acts while it is being arranged.
 */
function CustomizeDialog({ session, onSession, onClose }: { session: LayoutSession; onSession: (next: LayoutSession) => void; onClose: () => void }) {
  const t = useT();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const { draft } = session;
  const shown = new Set(draft.items.map((x) => x.id));
  const hidden = WIDGET_IDS.filter((id) => !shown.has(id));
  const nameOf = (id: WidgetId) => t(`home.widget.${id}.name`);

  // A new text each time, even when it repeats, so screen readers say it again.
  const announce = (text: string) => setNote((prev) => (prev === text ? `${text} ` : text));
  const change = (next: HomeLayout) => onSession(applyChange(session, next));

  function add(id: WidgetId) {
    change(showWidget(draft, id));
    announce(t("home.customize.added", { name: nameOf(id) }));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-tile="${id}"] [data-act="grip"]`)?.focus());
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
        title={t("home.customize.title")}
        description={t("home.customize.description")}
        size="xl"
        bodyClassName="p-4 sm:p-5"
        footer={
          <>
            <div className="flex flex-wrap gap-2 sm:mr-auto">
              <Button
                variant="outline"
                disabled={sameLayout(draft, DEFAULT_LAYOUT)}
                onClick={() => {
                  change(DEFAULT_LAYOUT);
                  announce(t("home.customize.resetDone"));
                }}
              >
                <RotateCcwIcon data-icon="inline-start" />
                {t("home.customize.reset")}
              </Button>
              <Button
                variant="ghost"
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
            <Button onClick={save}>{t("home.customize.done")}</Button>
          </>
        }
      >
        <div className="@container flex flex-col gap-8">
          <p role="status" className="sr-only">
            {note}
          </p>

          <section aria-labelledby="customize-shown" className="flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 id="customize-shown" className="text-base font-semibold">
                {t("home.customize.shown")}
              </h3>
              <p className="text-sm text-muted-foreground">{t("home.customize.howToMove")}</p>
            </div>
            {draft.items.length === 0 ? (
              <p className="rounded-xl bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">{t("home.customize.noneShown")}</p>
            ) : (
              <CustomizeCanvas layout={draft} onChange={change} announce={announce} />
            )}
          </section>

          <section aria-labelledby="customize-available" className="flex flex-col gap-3">
            <h3 id="customize-available" className="text-base font-semibold">
              {t("home.customize.available")}
            </h3>
            {hidden.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("home.customize.allShown")}</p>
            ) : (
              <ul className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3">
                {hidden.map((id) => (
                  <li key={id} data-avail={id} className="flex min-w-0 flex-col gap-2.5 rounded-2xl p-3 ring-1 ring-foreground/10">
                    <WidgetThumb id={id} className="h-16" />
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">{nameOf(id)}</p>
                        <p className="line-clamp-2 text-xs text-muted-foreground">{t(`home.widget.${id}.desc`)}</p>
                      </div>
                      <Button variant="outline" aria-label={t("home.customize.add", { name: nameOf(id) })} onClick={() => add(id)}>
                        <PlusIcon data-icon="inline-start" />
                        {t("home.customize.addShort")}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </Modal>

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("home.customize.unsavedTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("home.customize.unsavedDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("home.customize.keepEditing")}</AlertDialogCancel>
            <Button variant="outline" onClick={onClose}>
              {t("home.customize.discard")}
            </Button>
            <Button onClick={save}>{t("home.customize.save")}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
