import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { moveWidgetTo, type HomeLayout, type WidgetId } from "./layout-model";

const START_DISTANCE = 5;
const SLOT_MARGIN = 10;
const SCROLL_EDGE = 56;
const MAX_SCROLL_SPEED = 620;
const TILE_SELECTOR = "[data-tile]";
type Canvas = RefObject<HTMLOListElement | null>;
type Point = { x: number; y: number };
type Bounds = Point & { width: number; height: number };
type DropRow = { top: number; bottom: number; cells: { index: number; left: number; right: number }[] };

const bounds = (tile: HTMLElement): Bounds => ({ x: tile.offsetLeft, y: tile.offsetTop, width: tile.offsetWidth, height: tile.offsetHeight });

/** Keep hit testing in canvas coordinates. Animated or re-ordered DOM never moves the drag's targets. */
function measureRows(canvas: HTMLOListElement): DropRow[] {
  const rows: DropRow[] = [];
  Array.from(canvas.querySelectorAll<HTMLElement>(TILE_SELECTOR), (tile, index) => {
    const { x, y, width, height } = bounds(tile);
    const last = rows.at(-1);
    const cell = { index, left: x, right: x + width };
    if (last?.top === y) last.cells.push(cell);
    else rows.push({ top: y, bottom: y + height, cells: [cell] });
  });

  for (const [i, row] of rows.entries()) {
    const next = rows[i + 1];
    const prev = rows[i - 1];
    if (prev) row.top = prev.bottom;
    row.bottom = next ? (row.bottom + next.top) / 2 : Infinity;
    const [left, right] = row.cells;
    if (left && right) {
      left.right = right.left = (left.right + right.left) / 2;
      left.left = -Infinity;
      right.right = Infinity;
    } else if (left) {
      left.left = -Infinity;
      left.right = Infinity;
    }
  }
  const first = rows[0];
  if (first) first.top = -Infinity;
  return rows;
}

interface Lift {
  id: WidgetId;
  width: number;
  height: number;
  canvasHeight: number;
  size: HomeLayout["items"][number]["size"];
}

interface Gesture extends Lift {
  pointer: number;
  origin: Point;
  point: Point;
  grab: Point;
  start: HomeLayout;
  index: number;
  rows: DropRow[];
  active: boolean;
  inside: boolean;
  pane: HTMLElement | null;
  scroller: HTMLElement | null;
}

export function useCustomizeDrag(
  root: Canvas,
  layout: HomeLayout,
  { onLift, onDrop, onCancel }: { onLift: (id: WidgetId) => void; onDrop: (id: WidgetId, next: HomeLayout) => void; onCancel: (id: WidgetId) => void },
) {
  const gesture = useRef<Gesture | null>(null);
  const overlay = useRef<HTMLDivElement | null>(null);
  const [preview, setPreview] = useState<{ lift: Lift; order: HomeLayout; inside: boolean } | null>(null);
  const frame = useRef(0);
  const previousFrame = useRef<number | null>(null);

  function paintOverlay() {
    const drag = gesture.current;
    if (drag && overlay.current) {
      overlay.current.style.transform = `translate3d(${drag.point.x - drag.grab.x}px, ${drag.point.y - drag.grab.y}px, 0)`;
    }
  }

  function attachOverlay(node: HTMLDivElement | null) {
    overlay.current = node;
    paintOverlay();
  }

  function targetAt(drag: Gesture) {
    const box = root.current?.getBoundingClientRect();
    if (!box) return;
    const pane = drag.pane?.getBoundingClientRect() ?? box;
    const clip = drag.scroller?.getBoundingClientRect() ?? pane;
    const { x: clientX, y: clientY } = drag.point;
    const wasInside = drag.inside;
    drag.inside = clientX >= box.left && clientX <= box.right && clientY >= Math.max(box.top, clip.top) && clientY <= Math.min(pane.bottom, clip.bottom);
    if (!drag.inside) {
      if (wasInside) setPreview({ lift: drag, order: drag.start, inside: false });
      return;
    }
    const x = drag.point.x - box.left;
    const y = drag.point.y - box.top;
    // Keep the current target until the pointer clears its boundary on either axis.
    const currentRow = drag.rows.find((row) => row.cells.some((cell) => cell.index === drag.index));
    const currentCell = currentRow?.cells.find((cell) => cell.index === drag.index);
    const inCurrentSlot =
      currentRow &&
      currentCell &&
      y >= currentRow.top - SLOT_MARGIN &&
      y < currentRow.bottom + SLOT_MARGIN &&
      x >= currentCell.left - SLOT_MARGIN &&
      x < currentCell.right + SLOT_MARGIN;
    if (inCurrentSlot && wasInside) return;
    const next = drag.rows.find((row) => y >= row.top && y < row.bottom)?.cells.find((cell) => x >= cell.left && x < cell.right);
    const index = next?.index ?? drag.index;
    if (index === drag.index && wasInside) return;
    drag.index = index;
    setPreview({ lift: drag, order: moveWidgetTo(drag.start, drag.id, drag.index), inside: true });
  }

  function autoScroll(time: number) {
    const drag = gesture.current;
    if (!drag?.active) return;
    const elapsed = previousFrame.current === null ? 0 : Math.min(time - previousFrame.current, 32);
    previousFrame.current = time;
    const scroller = drag.scroller;
    if (scroller && drag.inside) {
      const box = scroller.getBoundingClientRect();
      const edge = Math.min(SCROLL_EDGE, box.height / 3);
      const top = Math.max(0, box.top + edge - drag.point.y);
      const bottom = Math.max(0, drag.point.y - (box.bottom - edge));
      const strength = Math.min(1, Math.max(top, bottom) / edge);
      const distance = (strength ** 2 * MAX_SCROLL_SPEED * elapsed) / 1000;
      if (distance >= 0.5) scroller.scrollTop += top > bottom ? -distance : distance;
    }
    frame.current = requestAnimationFrame(autoScroll);
  }

  function start(event: ReactPointerEvent<HTMLButtonElement>, id: WidgetId) {
    const canvas = root.current;
    const tile = event.currentTarget.closest<HTMLElement>(TILE_SELECTOR);
    const index = layout.items.findIndex((item) => item.id === id);
    const item = layout.items[index];
    if (!canvas || !tile || !item || event.button !== 0 || gesture.current) return;
    const box = tile.getBoundingClientRect();
    const point = { x: event.clientX, y: event.clientY };
    const pane = canvas.closest<HTMLElement>("[data-customize-pane]");
    if (event.pointerType === "mouse") {
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
    }
    gesture.current = {
      id,
      index,
      width: box.width,
      height: box.height,
      size: item.size,
      canvasHeight: canvas.offsetHeight,
      point,
      origin: point,
      grab: { x: point.x - box.left, y: point.y - box.top },
      rows: measureRows(canvas),
      start: layout,
      pointer: event.pointerId,
      active: false,
      inside: true,
      pane,
      scroller: pane && getComputedStyle(pane).overflowY === "auto" ? pane : canvas.closest<HTMLElement>(".overflow-y-auto"),
    };
  }

  const move = useEffectEvent((event: PointerEvent) => {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    drag.point = { x: event.clientX, y: event.clientY };
    if (!drag.active) {
      if (Math.hypot(drag.point.x - drag.origin.x, drag.point.y - drag.origin.y) < START_DISTANCE) return;
      drag.active = true;
      root.current?.setPointerCapture(event.pointerId);
      setPreview({ lift: drag, order: drag.start, inside: true });
      onLift(drag.id);
      frame.current = requestAnimationFrame(autoScroll);
    }
    event.preventDefault();
    targetAt(drag);
    paintOverlay();
  });

  const finish = useEffectEvent((commit: boolean) => {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    previousFrame.current = null;
    if (!drag.active) return;
    const canvas = root.current;
    if (canvas?.hasPointerCapture(drag.pointer)) canvas.releasePointerCapture(drag.pointer);
    setPreview(null);
    if (commit && drag.inside && layout === drag.start) onDrop(drag.id, moveWidgetTo(layout, drag.id, drag.index));
    else onCancel(drag.id);
  });

  const onScroll = useEffectEvent(() => {
    const drag = gesture.current;
    if (drag?.active) targetAt(drag);
  });

  useEffect(() => {
    if (gesture.current && gesture.current.start !== layout) finish(false);
  }, [layout]);

  useEffect(() => {
    function onUp(e: PointerEvent) {
      if (e.pointerId === gesture.current?.pointer) {
        if (gesture.current.active) move(e);
        finish(true);
      }
    }
    function onPointerCancel(e: PointerEvent) {
      if (e.pointerId === gesture.current?.pointer) finish(false);
    }
    function onLostCapture(e: PointerEvent) {
      if (e.target === root.current) onPointerCancel(e);
    }
    function onEscape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !gesture.current) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(false);
    }
    const cancel = () => finish(false);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("lostpointercapture", onLostCapture);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    return () => {
      cancelAnimationFrame(frame.current);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("lostpointercapture", onLostCapture);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
    };
  }, [root]);

  return { start, attachOverlay, preview };
}

/** Invert from the current painted position, even if a previous move hasn't finished. */
export function useCanvasMotion(root: Canvas, layout: HomeLayout, liftedId: WidgetId | undefined, reduced: boolean) {
  const snapshot = useRef(new Map<HTMLElement, { bounds: Bounds; animation?: Animation }>());
  const lastViewportWidth = useRef(0);
  useLayoutEffect(() => {
    // layout invalidates the measurements after order or width changes.
    if (!root.current || !layout.items.length) return;
    const geometryChanged = window.innerWidth !== lastViewportWidth.current;
    lastViewportWidth.current = window.innerWidth;
    const last = snapshot.current;
    const next = new Map<HTMLElement, { bounds: Bounds; animation?: Animation }>();
    for (const tile of root.current.querySelectorAll<HTMLElement>(TILE_SELECTOR)) {
      const current = bounds(tile);
      const previous = last.get(tile);
      const entry = { bounds: current } as { bounds: Bounds; animation?: Animation };
      next.set(tile, entry);
      if (!previous) continue;
      last.delete(tile);
      const transform = previous.animation ? getComputedStyle(tile).transform : "none";
      previous.animation?.cancel();
      if (reduced || geometryChanged || tile.dataset.tile === liftedId || !current.width || !current.height) continue;
      const matrix = transform === "none" ? null : new DOMMatrixReadOnly(transform);
      const dx = previous.bounds.x - current.x + (matrix?.e ?? 0);
      const dy = previous.bounds.y - current.y + (matrix?.f ?? 0);
      const sx = (previous.bounds.width * (matrix?.a ?? 1)) / current.width;
      const sy = (previous.bounds.height * (matrix?.d ?? 1)) / current.height;
      if (dx || dy || sx !== 1 || sy !== 1) {
        entry.animation = tile.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` }, { transform: "none" }], {
          duration: 200,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        });
      }
    }
    for (const entry of last.values()) entry.animation?.cancel();
    snapshot.current = next;
  }, [root, layout, liftedId, reduced]);
}
