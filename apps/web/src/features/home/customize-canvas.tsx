import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDownIcon, ArrowUpIcon, EyeOffIcon, GripVerticalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { hideWidget, moveWidgetTo, placements, resizeWidget, sameLayout, sizesOf, type HomeLayout, type WidgetId, type WidgetSize } from "./layout-model";
import { WidgetThumb } from "./widget-thumbs";

const SIZE_ORDER: readonly WidgetSize[] = ["compact", "wide"];
const DRAG_START_PX = 5;
/** After a block jumps, the pointer must travel this far before the next jump, so neighbours never flip back and forth. */
const SWAP_SLACK_PX = 16;
const EDGE_PX = 56;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

interface Drag {
  id: WidgetId;
  pointerId: number;
  origin: { x: number; y: number };
  /** Where the pointer grabbed the tile, from its top left corner. */
  grab: { x: number; y: number };
  width: number;
  x: number;
  y: number;
  active: boolean;
  start: HomeLayout;
  layout: HomeLayout;
  lastSwap: { x: number; y: number } | null;
}

/** Tiles slide to their new place instead of jumping (skipped for reduced motion). */
function useSlide(root: React.RefObject<HTMLElement | null>, key: unknown, off: boolean) {
  const last = useRef(new Map<string, { x: number; y: number }>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each new arrangement, which `key` stands for.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const base = el.getBoundingClientRect();
    const next = new Map<string, { x: number; y: number }>();
    for (const tile of el.querySelectorAll<HTMLElement>("[data-tile]")) {
      const r = tile.getBoundingClientRect();
      const pos = { x: r.left - base.left, y: r.top - base.top };
      const id = tile.dataset.tile ?? "";
      next.set(id, pos);
      const prev = last.current.get(id);
      if (!off && prev && (prev.x !== pos.x || prev.y !== pos.y) && typeof tile.animate === "function") {
        tile.animate([{ transform: `translate(${prev.x - pos.x}px, ${prev.y - pos.y}px)` }, { transform: "none" }], {
          duration: 180,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        });
      }
    }
    last.current = next;
  }, [key]);
}

/**
 * The blocks on Home as a grid of tiles, laid out the way a wide screen shows them: wide blocks across, compact ones
 * dealt left and right. A tile moves by dragging its grip (mouse or touch; Escape or a lost touch puts it back), by the
 * arrow keys on the grip, or by its up and down buttons; every move is announced.
 */
export function CustomizeCanvas({
  layout,
  onChange,
  announce,
}: {
  layout: HomeLayout;
  onChange: (next: HomeLayout) => void;
  announce: (text: string) => void;
}) {
  const t = useT();
  const reduced = useMediaQuery(REDUCED_MOTION);
  const root = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;

  const shown = drag?.active ? drag.layout : layout;
  const place = placements(shown.items);
  const nameOf = (id: WidgetId) => t(`home.widget.${id}.name`);
  const placeOf = (l: HomeLayout, id: WidgetId) => t(`home.customize.${placements(l.items).get(id) ?? "full"}`);
  const positionText = (l: HomeLayout, id: WidgetId) =>
    t("home.customize.movedTo", { name: nameOf(id), position: l.items.findIndex((x) => x.id === id) + 1, total: l.items.length, place: placeOf(l, id) });

  useSlide(root, shown, reduced);

  const refocus = (id: WidgetId, act: string) =>
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-tile="${id}"] [data-act="${act}"]`)?.focus());

  function moveTo(id: WidgetId, index: number, act: string) {
    const next = moveWidgetTo(layout, id, index);
    if (next === layout) return;
    onChange(next);
    announce(positionText(next, id));
    refocus(id, act);
  }

  function resize(id: WidgetId, size: WidgetSize) {
    const next = resizeWidget(layout, id, size);
    onChange(next);
    announce(t("home.customize.resized", { name: nameOf(id), size: t(`home.customize.${size}`), place: placeOf(next, id) }));
  }

  function hide(id: WidgetId) {
    onChange(hideWidget(layout, id));
    announce(t("home.customize.hidden", { name: nameOf(id) }));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-avail="${id}"] button`)?.focus());
  }

  function onGripKey(e: KeyboardEvent, id: WidgetId, index: number) {
    const last = layout.items.length - 1;
    const to =
      e.key === "ArrowUp" || e.key === "ArrowLeft"
        ? index - 1
        : e.key === "ArrowDown" || e.key === "ArrowRight"
          ? index + 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (to === null) return;
    e.preventDefault();
    if (to < 0 || to > last) return;
    moveTo(id, to, "grip");
  }

  function onGripDown(e: ReactPointerEvent<HTMLButtonElement>, id: WidgetId) {
    if (e.button !== 0 || drag) return;
    const tile = e.currentTarget.closest<HTMLElement>("[data-tile]");
    if (!tile) return;
    // A mouse press would start selecting text; keep the grip focused instead.
    if (e.pointerType === "mouse") {
      e.preventDefault();
      e.currentTarget.focus();
    }
    const r = tile.getBoundingClientRect();
    setDrag({
      id,
      pointerId: e.pointerId,
      origin: { x: e.clientX, y: e.clientY },
      grab: { x: e.clientX - r.left, y: e.clientY - r.top },
      width: r.width,
      x: e.clientX,
      y: e.clientY,
      active: false,
      start: layout,
      layout,
      lastSwap: null,
    });
  }

  const dragging = drag !== null;
  // While a pointer holds a tile: follow it, let the tile jump to the block under it, scroll near the edges, and
  // finish on release. Escape or a cancelled touch puts everything back where it was.
  // biome-ignore lint/correctness/useExhaustiveDependencies: listeners read the latest drag through dragRef; they only need (re)binding when a drag starts or ends.
  useEffect(() => {
    if (!dragging) return;
    const scroller = root.current?.closest<HTMLElement>(".overflow-y-auto") ?? null;
    // No text selection while a tile is held.
    const userSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";

    function hitTest(d: Drag): Drag {
      const under = document
        .elementsFromPoint(d.x, d.y)
        .map((el) => el.closest<HTMLElement>("[data-tile]"))
        .find((el): el is HTMLElement => !!el && !!root.current?.contains(el) && el.dataset.tile !== d.id);
      if (!under) return d;
      if (d.lastSwap && Math.hypot(d.x - d.lastSwap.x, d.y - d.lastSwap.y) < SWAP_SLACK_PX) return d;
      const to = d.layout.items.findIndex((x) => x.id === under.dataset.tile);
      const next = moveWidgetTo(d.layout, d.id, to);
      return next === d.layout ? d : { ...d, layout: next, lastSwap: { x: d.x, y: d.y } };
    }

    function update(next: Drag | null) {
      dragRef.current = next;
      setDrag(next);
    }

    function cancel() {
      const d = dragRef.current;
      if (d?.active) announce(t("home.customize.dragCancel", { name: nameOf(d.id) }));
      update(null);
    }

    function onMove(e: PointerEvent) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const moved = { ...d, x: e.clientX, y: e.clientY };
      if (!d.active) {
        if (Math.hypot(e.clientX - d.origin.x, e.clientY - d.origin.y) < DRAG_START_PX) return;
        moved.active = true;
        announce(t("home.customize.dragStart", { name: nameOf(d.id) }));
      }
      e.preventDefault();
      update(hitTest(moved));
    }

    function onUp(e: PointerEvent) {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      update(null);
      if (!d.active) return;
      if (!sameLayout(d.layout, d.start)) onChange(d.layout);
      announce(positionText(d.layout, d.id));
      refocus(d.id, "grip");
    }

    function onCancel(e: PointerEvent) {
      if (e.pointerId === dragRef.current?.pointerId) cancel();
    }

    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key !== "Escape" || !dragRef.current) return;
      // Ahead of the dialog's own Escape handler: Escape drops the tile, it does not close the dialog.
      e.preventDefault();
      e.stopImmediatePropagation();
      const id = dragRef.current.id;
      cancel();
      refocus(id, "grip");
    }

    let frame = 0;
    function autoScroll() {
      const d = dragRef.current;
      if (d?.active && scroller) {
        const box = scroller.getBoundingClientRect();
        const step =
          d.y < box.top + EDGE_PX ? -Math.ceil((box.top + EDGE_PX - d.y) / 4) : d.y > box.bottom - EDGE_PX ? Math.ceil((d.y - box.bottom + EDGE_PX) / 4) : 0;
        if (step !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop += step;
          if (scroller.scrollTop !== before) update(hitTest(d));
        }
      }
      frame = requestAnimationFrame(autoScroll);
    }
    frame = requestAnimationFrame(autoScroll);

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.userSelect = userSelect;
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [dragging]);

  const total = shown.items.length;
  const lifted = drag?.active ? drag : null;

  return (
    <>
      <ol ref={root} aria-label={t("home.customize.shown")} className="grid gap-3 overflow-x-clip @2xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        {shown.items.map(({ id, size }, i) => {
          const name = nameOf(id);
          const sizes = SIZE_ORDER.filter((s) => sizesOf(id).includes(s));
          const where = place.get(id) ?? "full";
          const isLifted = lifted?.id === id;
          return (
            <li
              key={id}
              data-tile={id}
              data-place={where}
              className={cn(
                "flex min-w-0 flex-col gap-2.5 rounded-2xl bg-card p-3 ring-1 ring-foreground/10",
                where === "full" && "@2xl:col-span-2",
                isLifted && "bg-primary/5 outline-2 -outline-offset-2 outline-primary/60 outline-dashed",
              )}
            >
              <div className={cn("flex min-w-0 items-center gap-2", isLifted && "opacity-40")}>
                <Button
                  variant="ghost"
                  size="icon"
                  data-act="grip"
                  className="shrink-0 cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
                  aria-label={t("home.customize.grip", { name })}
                  title={t("home.customize.gripHint")}
                  onPointerDown={(e) => onGripDown(e, id)}
                  onKeyDown={(e) => onGripKey(e, id, i)}
                >
                  <GripVerticalIcon />
                </Button>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t(`home.customize.${where}`)} · {t("home.customize.position", { position: i + 1, total })}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  data-act="hide"
                  className="shrink-0"
                  aria-label={t("home.customize.hide", { name })}
                  title={t("home.customize.hide", { name })}
                  onClick={() => hide(id)}
                >
                  <EyeOffIcon />
                </Button>
              </div>
              <WidgetThumb id={id} className={cn(isLifted && "opacity-40")} />
              <div className={cn("flex flex-wrap items-center gap-2", isLifted && "opacity-40")}>
                {sizes.length > 1 ? (
                  <SegmentedControl
                    size="sm"
                    role="radiogroup"
                    value={size}
                    onValueChange={(v) => resize(id, v as WidgetSize)}
                    aria-label={t("home.customize.sizeLabel", { name })}
                  >
                    {sizes.map((s) => (
                      <SegmentedControlItem key={s} value={s}>
                        {t(`home.customize.${s}`)}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                ) : (
                  <span className="text-xs text-muted-foreground">{t("home.customize.onlyWide")}</span>
                )}
                <span className="ml-auto flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    data-act="up"
                    disabled={i === 0}
                    aria-label={t("home.customize.up", { name })}
                    title={t("home.customize.up", { name })}
                    onClick={() => moveTo(id, i - 1, i - 1 === 0 ? "down" : "up")}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    data-act="down"
                    disabled={i === total - 1}
                    aria-label={t("home.customize.down", { name })}
                    title={t("home.customize.down", { name })}
                    onClick={() => moveTo(id, i + 1, i + 1 === total - 1 ? "up" : "down")}
                  >
                    <ArrowDownIcon />
                  </Button>
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {lifted &&
        createPortal(
          <div
            aria-hidden="true"
            className="pointer-events-none fixed top-0 left-0 z-[100] flex flex-col gap-2.5 rounded-2xl bg-card p-3 shadow-xl ring-1 ring-foreground/15"
            style={{ width: lifted.width, transform: `translate(${lifted.x - lifted.grab.x}px, ${lifted.y - lifted.grab.y}px)` }}
          >
            <p className="flex items-center gap-2 truncate font-medium">
              <GripVerticalIcon className="size-4 text-muted-foreground" />
              {nameOf(lifted.id)}
            </p>
            <WidgetThumb id={lifted.id} />
          </div>,
          document.body,
        )}
    </>
  );
}
