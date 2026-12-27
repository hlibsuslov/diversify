import { useEffect, useRef } from "react";
import stillsUrl from "@/assets/mascot/stills.webp";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { FILMS, SHEETS } from "./mascot-films";
import { directionOf, type Figure, nextPictureIn, pictureAt, pictureOfGaze } from "./mascot-play";

const FILM_URLS = import.meta.glob<string>(["@/assets/mascot/*.webp", "!@/assets/mascot/stills.webp"], { eager: true, import: "default", query: "?url" });
const filmUrl = (mood: Figure) => FILM_URLS[`/src/assets/mascot/${mood}.webp`]!;
const ORDER = Object.keys(FILMS) as Figure[];

/** One change of mood into the next, in ms. */
const FADE = 140;
/** How long a picture stands for a film that isn't played, in ms. */
const HOLD = 1_200;
/** How soon its eyes are where the pointer is, in ms. */
const FOLLOWS = 90;

const loaded = new Map<string, Promise<HTMLImageElement>>();
/** A sheet that can be drawn without a pause. One that didn't come is asked for again the next time. */
function load(url: string): Promise<HTMLImageElement> {
  let sheet = loaded.get(url);
  if (!sheet) {
    const image = new Image();
    image.src = url;
    sheet = image.decode().then(() => image);
    sheet.catch(() => loaded.delete(url));
    loaded.set(url, sheet);
  }
  return sheet;
}

type Picture = { sheet: HTMLImageElement; side: number; cell: number };

/** Draws one picture over the last, the first ones of a new mood through it. */
class Paper {
  private last: Picture | null = null;
  private under: HTMLCanvasElement | null = null;
  private fadeFrom = 0;
  constructor(private readonly canvas: HTMLCanvasElement) {}

  /** What is on it now is what the next pictures come out of. */
  turn(now: number): void {
    if (!this.last) return;
    const copy = document.createElement("canvas");
    copy.width = this.canvas.width;
    copy.height = this.canvas.height;
    copy.getContext("2d")?.drawImage(this.canvas, 0, 0);
    this.under = copy;
    this.fadeFrom = now;
  }

  /** Whether it is done: nothing of the last mood is left. */
  draw(picture: Picture, now: number): boolean {
    const paper = this.canvas.getContext("2d");
    if (!paper) return true;
    const k = this.under ? Math.min(Math.max((now - this.fadeFrom) / FADE, 0), 1) : 1;
    const { sheet, side, cell } = picture;
    if (!this.under && this.last?.sheet === sheet && this.last.cell === cell) return true;
    const size = this.canvas.width;
    paper.clearRect(0, 0, size, size);
    paper.imageSmoothingQuality = "high";
    paper.globalCompositeOperation = "lighter";
    if (this.under && k < 1) {
      paper.globalAlpha = 1 - k;
      paper.drawImage(this.under, 0, 0);
    }
    paper.globalAlpha = k;
    paper.drawImage(sheet, (cell % SHEETS.columns) * side, Math.floor(cell / SHEETS.columns) * side, side, side, 0, 0, size, size);
    paper.globalAlpha = 1;
    this.last = picture;
    if (k === 1) this.under = null;
    return k === 1;
  }
}

/**
 * The mascot inside the panel (docs/design/mascot.md), in 3D at every size. It stands still unless `live`: it moves while something happens, and
 * with "once" a single round of it, after which `onOver` is called. As `gaze` it follows the pointer with its eyes. Decoration for a screen reader:
 * the words beside it say what it shows. Give it a size; the figure fills about three quarters of its square, the rest is room for its arms. One
 * that also reacts to a press or to what is done on the page: `LivelyMascot`.
 */
export function Mascot({
  mood,
  live = false,
  take = 0,
  onOver,
  className,
}: {
  mood: Figure;
  live?: boolean | "once";
  /** Another number plays the same film from its start again. */
  take?: number;
  onOver?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const calm = useMediaQuery("(prefers-reduced-motion: reduce)");
  const canvas = useRef<HTMLCanvasElement>(null);
  const paper = useRef<Paper>(undefined);
  const over = useRef(onOver);
  useEffect(() => {
    over.current = onOver;
  });
  const moves = calm ? false : live;
  const follows = mood === "gaze" && !calm;

  // biome-ignore lint/correctness/useExhaustiveDependencies: another film, or the same once more, starts it again.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    if (!paper.current) {
      el.width = el.height = Math.round((el.clientWidth || 48) * Math.max(window.devicePixelRatio, 1));
      paper.current = new Paper(el);
    }
    const on = paper.current;
    let gone = false;
    let playing = false;
    let next = 0;
    let nap: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(nap);
      cancelAnimationFrame(next);
    };
    /** Goes on until `at` says that it moves no more, with no work between two pictures (`stands`, in ms). `wake` starts it again. */
    const run = (at: (ms: number) => { picture: Picture; over: boolean; stands?: number }, ended?: () => void) => {
      stop();
      const from = performance.now();
      on.turn(from);
      const tick = (now: number) => {
        const { picture, over: still, stands = 0 } = at(Math.max(now - from, 0));
        const done = on.draw(picture, now);
        next = 0;
        if (still && done) return ended?.();
        const draw = () => {
          next = requestAnimationFrame(tick);
        };
        // A hidden tab has no animation frames, so it does nothing there.
        if (done && stands > 0) nap = setTimeout(draw, stands);
        else draw();
      };
      tick(from);
      return () => {
        if (!next && !gone) next = requestAnimationFrame(tick);
      };
    };
    // Until its film is there, and for good if it doesn't come, it stands.
    load(stillsUrl).then(
      (sheet) => !gone && !playing && run(() => ({ picture: { sheet, side: SHEETS.still, cell: ORDER.indexOf(mood) }, over: true })),
      () => undefined,
    );
    let leave: (() => void) | undefined;
    const film = moves || follows ? load(filmUrl(mood)) : null;
    film?.then(
      (sheet) => {
        if (gone) return;
        playing = true;
        const picture = (cell: number) => ({ sheet, side: SHEETS.side, cell });
        if (follows) leave = follow(el, (at) => run((ms) => (({ cell, over: there }) => ({ picture: picture(cell), over: there }))(at(ms))));
        else
          run(
            (ms) => (({ picture: cell, over: still }) => ({ picture: picture(cell), over: still, stands: nextPictureIn(ms) }))(pictureAt(mood, moves, ms)),
            () => over.current?.(),
          );
      },
      () => !gone && setTimeout(() => !gone && over.current?.(), HOLD),
    );
    return () => {
      gone = true;
      leave?.();
      stop();
    };
  }, [mood, moves, follows, take]);

  // Without its film, it shows the picture for as long as a glance takes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another film, or the same once more, starts it again.
  useEffect(() => {
    if (!calm || !live) return;
    const id = setTimeout(() => over.current?.(), HOLD);
    return () => clearTimeout(id);
  }, [mood, live, calm, take]);

  return (
    <span aria-hidden="true" data-mascot={mood} className={cn("block aspect-square shrink-0 select-none", className)}>
      <canvas ref={canvas} className="block size-full" />
    </span>
  );
}

/** Lets its eyes go after the pointer, wherever on the page it is. Returns how to end it. */
function follow(el: HTMLElement, play: (at: (ms: number) => { cell: number; over: boolean }) => () => void): () => void {
  const goal = { x: 0, y: 0 };
  const eyes = { x: 0, y: 0 };
  let before = 0;
  const wake = play((ms) => {
    const k = 1 - Math.exp(-Math.min(ms - before, 50) / FOLLOWS);
    before = ms;
    eyes.x += (goal.x - eyes.x) * k;
    eyes.y += (goal.y - eyes.y) * k;
    const there = Math.hypot(goal.x - eyes.x, goal.y - eyes.y) < 0.01;
    return { cell: pictureOfGaze(there ? goal : eyes), over: there };
  });
  const look = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const box = el.getBoundingClientRect();
    Object.assign(goal, directionOf(e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2));
    wake();
  };
  window.addEventListener("pointermove", look, { passive: true });
  return () => window.removeEventListener("pointermove", look);
}
