import { useRef, type KeyboardEvent, type RefCallback } from "react";
import { createPortal } from "react-dom";
import { ArrowDownIcon, ArrowUpIcon, Columns2Icon, EyeOffIcon, GripVerticalIcon, RectangleHorizontalIcon } from "lucide-react";
import { ToggleGroup } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useCanvasMotion, useCustomizeDrag } from "./customize-motion";
import { hideWidget, moveWidgetTo, placements, resizeWidget, sizesOf, type HomeLayout, type WidgetId, type WidgetSize } from "./layout-model";
import { WidgetThumb } from "./widget-thumbs";

const SIZE_ICONS = { compact: Columns2Icon, wide: RectangleHorizontalIcon } as const;
const CARD = "flex min-w-0 origin-top-left flex-col gap-2 rounded-xl border border-border p-2.5 sm:p-3";
const HEADER = "flex min-w-0 items-center gap-1.5";
const ICON_CONTROL = "flex size-7 shrink-0 items-center justify-center rounded-md";
const WIDTH_CONTROL = cn(
  ICON_CONTROL,
  "text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
  "data-[selected]:bg-primary/8 data-[selected]:text-primary data-[selected]:ring-1 data-[selected]:ring-primary/50 data-[selected]:ring-inset",
);

function DragOverlay({
  lift,
  name,
  attach,
}: {
  lift: { id: WidgetId; size: WidgetSize; width: number; height: number };
  name: string;
  attach: RefCallback<HTMLDivElement>;
}) {
  const t = useT();
  return createPortal(
    <div
      ref={attach}
      data-drag-overlay
      aria-hidden="true"
      className={cn(CARD, "pointer-events-none fixed top-0 left-0 z-[100] bg-popover text-popover-foreground shadow-xl will-change-transform")}
      style={{ width: lift.width, height: lift.height }}
    >
      <div className={HEADER}>
        <span className={ICON_CONTROL}>
          <GripVerticalIcon className="size-4" />
        </span>
        <p className="min-w-0 flex-1 truncate font-semibold">{name}</p>
        {sizesOf(lift.id).length > 1 ? (
          <span className="flex gap-0.5">
            {Object.entries(SIZE_ICONS).map(([size, Icon]) => (
              <span key={size} className={WIDTH_CONTROL} data-selected={size === lift.size ? "" : undefined}>
                <Icon className="size-4" />
              </span>
            ))}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{t("home.customize.full")}</span>
        )}
        <span className={ICON_CONTROL}>
          <EyeOffIcon className="size-4" />
        </span>
      </div>
      <WidgetThumb id={lift.id} />
    </div>,
    document.body,
  );
}

/** The editor previews the same order and placements used by the dashboard. */
export function CustomizeCanvas({
  layout,
  onChange,
  announce,
  focusLibrary,
}: {
  layout: HomeLayout;
  onChange: (next: HomeLayout) => void;
  announce: (text: string) => void;
  focusLibrary: (id: WidgetId) => void;
}) {
  const t = useT();
  const root = useRef<HTMLOListElement>(null);
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const nameOf = (id: WidgetId) => t(`home.widget.${id}.name`);
  const placeOf = (order: HomeLayout, id: WidgetId) => t(`home.customize.${placements(order.items).get(id) ?? "full"}`);
  const positionText = (order: HomeLayout, id: WidgetId) =>
    t("home.customize.movedTo", {
      name: nameOf(id),
      position: order.items.findIndex((x) => x.id === id) + 1,
      total: order.items.length,
      place: placeOf(order, id),
    });
  const refocus = (id: WidgetId, scroll = false) =>
    requestAnimationFrame(() => {
      const grip = root.current?.querySelector<HTMLElement>(`[data-tile="${id}"] [data-act="grip"]`);
      grip?.focus({ preventScroll: true });
      if (scroll) grip?.scrollIntoView({ block: "nearest" });
    });

  const { start, attachOverlay, preview } = useCustomizeDrag(root, layout, {
    onLift: (id) => announce(t("home.customize.dragStart", { name: nameOf(id) })),
    onDrop: (id, order) => {
      if (order !== layout) onChange(order);
      announce(positionText(order, id));
      refocus(id);
    },
    onCancel: (id) => {
      announce(t("home.customize.dragCancel", { name: nameOf(id) }));
      refocus(id);
    },
  });
  const shown = preview?.order ?? layout;
  const place = placements(shown.items);
  useCanvasMotion(root, shown, preview?.lift.id, reduced);

  function moveTo(id: WidgetId, index: number) {
    const next = moveWidgetTo(layout, id, index);
    if (next === layout) return;
    onChange(next);
    announce(positionText(next, id));
    refocus(id, true);
  }

  function resize(id: WidgetId, size: WidgetSize) {
    const next = resizeWidget(layout, id, size);
    onChange(next);
    announce(t("home.customize.resized", { name: nameOf(id), size: t(`home.customize.${size}`), place: placeOf(next, id) }));
  }

  function onGripKey(event: KeyboardEvent, id: WidgetId, index: number) {
    const targets: Record<string, number> = {
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      Home: 0,
      End: layout.items.length - 1,
    };
    if (!Object.hasOwn(targets, event.key) || preview) return;
    event.preventDefault();
    const target = targets[event.key];
    if (target !== undefined) moveTo(id, target);
  }

  return (
    <>
      <ol
        ref={root}
        aria-label={t("home.customize.shown")}
        className="relative grid content-start gap-3 @xl:grid-cols-2"
        style={{ minHeight: preview?.lift.canvasHeight }}
      >
        {shown.items.map(({ id, size }, index) => {
          const name = nameOf(id);
          const where = place.get(id) ?? "full";
          const isLifted = preview?.lift.id === id;
          const isDropSlot = isLifted && preview?.inside;
          return (
            <li
              key={id}
              data-tile={id}
              data-place={where}
              data-drop-slot={isDropSlot ? "" : undefined}
              className={cn(CARD, where === "full" && "@xl:col-span-2", isDropSlot && "border-primary/75 border-dashed bg-primary/4")}
            >
              <div className={cn(HEADER, isLifted && "opacity-0")}>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      data-act="grip"
                      className="size-7 cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
                      aria-label={t("home.customize.grip", { name })}
                      title={t("home.customize.gripHint")}
                      onPointerDown={(e) => start(e, id)}
                      onKeyDown={(e) => onGripKey(e, id, index)}
                    >
                      <GripVerticalIcon />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-max max-w-[calc(100vw-2rem)] gap-0.5 p-1">
                    {(
                      [
                        { offset: -1, label: "up", Icon: ArrowUpIcon },
                        { offset: 1, label: "down", Icon: ArrowDownIcon },
                      ] as const
                    ).map(({ offset, label, Icon }) => (
                      <PopoverClose asChild key={label}>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="justify-start"
                          disabled={index + offset < 0 || index + offset >= shown.items.length}
                          onClick={() => moveTo(id, index + offset)}
                        >
                          <Icon data-icon="inline-start" />
                          {t(`home.customize.${label}`, { name })}
                        </Button>
                      </PopoverClose>
                    ))}
                  </PopoverContent>
                </Popover>
                <p className="min-w-0 flex-1 truncate font-semibold" title={name}>
                  {name}
                </p>
                {sizesOf(id).length > 1 ? (
                  <ToggleGroup.Root
                    type="single"
                    value={size}
                    role="radiogroup"
                    aria-label={t("home.customize.sizeLabel", { name })}
                    className="flex shrink-0 gap-0.5"
                    onValueChange={(next) => {
                      if (next === "compact" || next === "wide") resize(id, next);
                    }}
                  >
                    {Object.entries(SIZE_ICONS).map(([value, Icon]) => (
                      <Tooltip key={value}>
                        <TooltipTrigger asChild>
                          <ToggleGroup.Item
                            value={value}
                            data-selected={value === size ? "" : undefined}
                            aria-label={t(value === "compact" ? "home.customize.compact" : "home.customize.wide")}
                            className={WIDTH_CONTROL}
                          >
                            <Icon className="size-4" />
                          </ToggleGroup.Item>
                        </TooltipTrigger>
                        <TooltipContent sideOffset={4}>{t(value === "compact" ? "home.customize.compact" : "home.customize.wide")}</TooltipContent>
                      </Tooltip>
                    ))}
                  </ToggleGroup.Root>
                ) : (
                  <span className="shrink-0 text-xs text-muted-foreground" title={t("home.customize.onlyWide")}>
                    {t("home.customize.full")}
                  </span>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-act="hide"
                  className="size-7"
                  aria-label={t("home.customize.hide", { name })}
                  title={t("home.customize.hide", { name })}
                  onClick={() => {
                    onChange(hideWidget(layout, id));
                    announce(t("home.customize.hidden", { name }));
                    focusLibrary(id);
                  }}
                >
                  <EyeOffIcon />
                </Button>
              </div>
              <WidgetThumb id={id} className={isLifted ? "invisible" : undefined} />
            </li>
          );
        })}
      </ol>
      {preview && <DragOverlay lift={preview.lift} name={nameOf(preview.lift.id)} attach={attachOverlay} />}
    </>
  );
}
