import { useRef, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, EyeOffIcon, PlusIcon, RotateCcwIcon, SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Modal } from "@/components/common/modal";
import { useT } from "@/lib/i18n";
import {
  addWidget,
  isDefaultLayout,
  moveWidget,
  placements,
  removeWidget,
  resetLayout,
  resizeWidget,
  sizesOf,
  useHomeLayout,
  WIDGET_IDS,
  type WidgetId,
  type WidgetSize,
} from "./layout";
import { WIDGETS } from "./widgets";

const SIZE_ORDER: readonly WidgetSize[] = ["compact", "wide"];

function IconBubble({ id }: { id: WidgetId }) {
  const Icon = WIDGETS[id].icon;
  return (
    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
      <Icon className="size-4" aria-hidden="true" />
    </span>
  );
}

/**
 * Pick the blocks on Home and their order. Order is the list order: wide blocks take a full row and the compact
 * ones between them alternate left and right, which each row says out loud.
 */
function CustomizeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const items = useHomeLayout();
  const place = placements(items);
  const body = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  const shown = new Set(items.map((x) => x.id));
  const hidden = WIDGET_IDS.filter((id) => !shown.has(id));
  const nameOf = (id: WidgetId) => t(`home.widget.${id}.name`);

  // The row that was acted on may have moved or vanished: put the keyboard back where the person was working.
  const focus = (selector: string) =>
    requestAnimationFrame(() => {
      body.current?.querySelector<HTMLElement>(selector)?.focus();
    });

  function move(id: WidgetId, by: -1 | 1) {
    const to = items.findIndex((x) => x.id === id) + by;
    moveWidget(id, by);
    setNote(t("home.customize.moved", { name: nameOf(id), position: to + 1, total: items.length }));
    const more = by < 0 ? to > 0 : to < items.length - 1;
    focus(`[data-widget="${id}"] [data-act="${(by < 0) === more ? "up" : "down"}"]`);
  }

  function add(id: WidgetId) {
    addWidget(id);
    setNote(t("home.customize.added", { name: nameOf(id) }));
    focus(`[data-widget="${id}"] [data-act="hide"]`);
  }

  function hide(id: WidgetId) {
    removeWidget(id);
    setNote(t("home.customize.hidden", { name: nameOf(id) }));
    focus(`[data-avail="${id}"] button`);
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={t("home.customize.title")}
      description={t("home.customize.description")}
      size="lg"
      bodyClassName="p-5"
      footer={
        <>
          <Button
            variant="outline"
            className="sm:mr-auto"
            disabled={isDefaultLayout(items)}
            onClick={() => {
              resetLayout();
              setNote(t("home.customize.resetDone"));
            }}
          >
            <RotateCcwIcon data-icon="inline-start" />
            {t("home.customize.reset")}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("home.customize.done")}</Button>
        </>
      }
    >
      <div ref={body} className="flex flex-col gap-8">
        <p role="status" className="sr-only">
          {note}
        </p>

        <section aria-labelledby="customize-shown" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 id="customize-shown" className="text-base font-semibold">
              {t("home.customize.shown")}
            </h3>
            <p className="text-sm text-muted-foreground">{t("home.customize.sizeNote")}</p>
          </div>
          {items.length === 0 ? (
            <p className="rounded-xl bg-muted/50 px-4 py-6 text-center text-sm text-muted-foreground">{t("home.customize.noneShown")}</p>
          ) : (
            <ol className="divide-y divide-border/70 rounded-xl ring-1 ring-foreground/10">
              {items.map(({ id, size }, i) => {
                const name = nameOf(id);
                const sizes = SIZE_ORDER.filter((s) => sizesOf(id).includes(s));
                return (
                  <li key={id} data-widget={id} className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3">
                    <IconBubble id={id} />
                    <div className="min-w-0 flex-1 basis-32">
                      <p className="truncate font-medium">{name}</p>
                      <p className="text-sm text-muted-foreground">{t(`home.customize.${place.get(id) ?? "full"}`)}</p>
                    </div>
                    <div className="flex w-full items-center gap-1 sm:w-auto">
                      {sizes.length > 1 && (
                        <ToggleGroup
                          type="single"
                          variant="outline"
                          size="sm"
                          value={size}
                          onValueChange={(v) => v && resizeWidget(id, v as WidgetSize)}
                          aria-label={t("home.customize.sizeLabel", { name })}
                          className="mr-auto sm:mr-2"
                        >
                          {sizes.map((s) => (
                            <ToggleGroupItem key={s} value={s}>
                              {t(`home.customize.${s}`)}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      )}
                      <span className="ml-auto flex gap-1 sm:ml-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          data-act="up"
                          disabled={i === 0}
                          aria-label={t("home.customize.up", { name })}
                          title={t("home.customize.up", { name })}
                          onClick={() => move(id, -1)}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          data-act="down"
                          disabled={i === items.length - 1}
                          aria-label={t("home.customize.down", { name })}
                          title={t("home.customize.down", { name })}
                          onClick={() => move(id, 1)}
                        >
                          <ArrowDownIcon />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          data-act="hide"
                          aria-label={t("home.customize.hide", { name })}
                          title={t("home.customize.hide", { name })}
                          onClick={() => hide(id)}
                        >
                          <EyeOffIcon />
                        </Button>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <section aria-labelledby="customize-available" className="flex flex-col gap-3">
          <h3 id="customize-available" className="text-base font-semibold">
            {t("home.customize.available")}
          </h3>
          {hidden.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("home.customize.allShown")}</p>
          ) : (
            <ul className="divide-y divide-border/70 rounded-xl ring-1 ring-foreground/10">
              {hidden.map((id) => (
                <li key={id} data-avail={id} className="flex items-center gap-3 px-4 py-3">
                  <IconBubble id={id} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{nameOf(id)}</p>
                    <p className="text-sm text-muted-foreground">{t(`home.widget.${id}.desc`)}</p>
                  </div>
                  <Button variant="outline" size="sm" aria-label={t("home.customize.add", { name: nameOf(id) })} onClick={() => add(id)}>
                    <PlusIcon data-icon="inline-start" />
                    {t("home.customize.addShort")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}

/** The Customize button for Home and the dialog it opens. */
export function CustomizeHome() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  // The dialog has no Radix trigger, so give focus back to the button that opened it.
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <>
      <Button ref={opener} variant="ghost" size="lg" className="text-muted-foreground hover:text-foreground" onClick={() => setOpen(true)}>
        <SlidersHorizontalIcon data-icon="inline-start" />
        {t("home.customize.button")}
      </Button>
      <CustomizeDialog open={open} onOpenChange={onOpenChange} />
    </>
  );
}
