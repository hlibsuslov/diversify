/**
 * What the Home screen shows, in which order and how wide, as plain data: no storage and no React here, so every rule
 * can be tested on its own. layout.ts keeps it in this browser.
 *
 * Stored shape (schema `v: 1`): `{ v: 1, items: [{ id, size }], hidden: [id] }`.
 * - `items` are the blocks on Home in reading order. Wide blocks take a full row; the compact blocks between two wide
 *   ones are dealt out left, right, left, right on wide screens, and a compact block with no partner takes the full
 *   width (see `arrange`).
 * - `hidden` are the blocks the person took off Home. It was added later and old readers ignore it, so a build without
 *   it still reads the same layout. A record without it is from before: every block that existed then and is not on
 *   Home was hidden by hand (`V1_CATALOG`).
 * - A block the record has never heard of is new: it joins Home if it is part of the default Home, otherwise it waits in
 *   the catalog. A hidden block is never put back on its own.
 */

export type WidgetSize = "compact" | "wide";

/** Sizes each block supports. The first one is what the block gets when it is added. */
export const WIDGET_SIZES = {
  status: ["wide"],
  deposits: ["compact", "wide"],
  holdings: ["compact", "wide"],
  strategies: ["compact", "wide"],
  recent: ["compact", "wide"],
  network: ["wide", "compact"],
  gas: ["compact", "wide"],
  watchlist: ["compact", "wide"],
  buysChart: ["compact", "wide"],
  pots: ["compact", "wide"],
  nextBuys: ["compact", "wide"],
  feeSpend: ["compact", "wide"],
  movers: ["compact", "wide"],
} as const satisfies Record<string, readonly WidgetSize[]>;

export type WidgetId = keyof typeof WIDGET_SIZES;
export const WIDGET_IDS = Object.keys(WIDGET_SIZES) as WidgetId[];

/** Every block that existed when layouts were saved without a `hidden` list. Never add to it. */
const V1_CATALOG: readonly string[] = [
  "status",
  "deposits",
  "holdings",
  "strategies",
  "recent",
  "network",
  "gas",
  "watchlist",
  "buysChart",
  "pots",
  "nextBuys",
  "feeSpend",
  "movers",
];

export const sizesOf = (id: WidgetId): readonly WidgetSize[] => WIDGET_SIZES[id];
export const defaultSize = (id: WidgetId): WidgetSize => sizesOf(id)[0] ?? "compact";
export const isWidgetId = (x: unknown): x is WidgetId => typeof x === "string" && Object.hasOwn(WIDGET_SIZES, x);

export interface LayoutItem {
  id: WidgetId;
  size: WidgetSize;
}
export interface HomeLayout {
  v: 1;
  items: LayoutItem[];
  hidden: WidgetId[];
}

const DEFAULT_ITEMS: LayoutItem[] = [
  { id: "status", size: "wide" },
  { id: "deposits", size: "compact" },
  { id: "holdings", size: "compact" },
  { id: "strategies", size: "compact" },
  { id: "recent", size: "compact" },
  { id: "network", size: "wide" },
];

/** Today's Home: the numbers, then two columns that alternate left and right, then the network line. */
export const DEFAULT_LAYOUT: HomeLayout = {
  v: 1,
  items: DEFAULT_ITEMS,
  hidden: WIDGET_IDS.filter((id) => !DEFAULT_ITEMS.some((x) => x.id === id)),
};

// ---------- reading a saved layout ----------

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/**
 * A saved value as a layout, or null when it is not one (then Home uses the default). Unknown blocks are dropped,
 * repeats kept once, a size the block does not have falls back to its first size.
 */
export function parseLayout(raw: unknown): HomeLayout | null {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.items)) return null;
  const seen = new Set<WidgetId>();
  const items: LayoutItem[] = [];
  for (const entry of raw.items as unknown[]) {
    if (!isRecord(entry) || !isWidgetId(entry.id) || seen.has(entry.id)) continue;
    const id = entry.id;
    seen.add(id);
    items.push({ id, size: sizesOf(id).find((s) => s === entry.size) ?? defaultSize(id) });
  }

  const hidden: WidgetId[] = [];
  const known = Array.isArray(raw.hidden) ? (raw.hidden as unknown[]) : V1_CATALOG;
  for (const id of known) {
    if (!isWidgetId(id) || seen.has(id)) continue;
    seen.add(id);
    hidden.push(id);
  }

  let layout: HomeLayout = { v: 1, items, hidden };
  for (const id of WIDGET_IDS) {
    if (seen.has(id)) continue;
    layout = DEFAULT_ITEMS.some((x) => x.id === id) ? showWidget(layout, id) : { ...layout, hidden: [...layout.hidden, id] };
  }
  return layout;
}

/** The text saved in the browser as a layout: nothing saved, damaged text or a foreign shape all give the default. */
export function readLayout(text: string | null): HomeLayout {
  if (text === null) return DEFAULT_LAYOUT;
  try {
    return parseLayout(JSON.parse(text)) ?? DEFAULT_LAYOUT;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

// ---------- editing ----------

const indexOf = (layout: HomeLayout, id: WidgetId) => layout.items.findIndex((x) => x.id === id);

/** Puts a shown block at `index` (clamped to the list). */
export function moveWidgetTo(layout: HomeLayout, id: WidgetId, index: number): HomeLayout {
  const from = indexOf(layout, id);
  const item = layout.items[from];
  if (!item) return layout;
  const to = Math.max(0, Math.min(layout.items.length - 1, index));
  if (to === from) return layout;
  const items = layout.items.filter((x) => x.id !== id);
  items.splice(to, 0, item);
  return { ...layout, items };
}

export const moveWidgetBy = (layout: HomeLayout, id: WidgetId, by: number): HomeLayout => moveWidgetTo(layout, id, indexOf(layout, id) + by);

export const resizeWidget = (layout: HomeLayout, id: WidgetId, size: WidgetSize): HomeLayout =>
  sizesOf(id).includes(size) ? { ...layout, items: layout.items.map((x) => (x.id === id ? { ...x, size } : x)) } : layout;

export function hideWidget(layout: HomeLayout, id: WidgetId): HomeLayout {
  if (indexOf(layout, id) < 0) return layout;
  return { ...layout, items: layout.items.filter((x) => x.id !== id), hidden: [...layout.hidden, id] };
}

/** A block back from the catalog joins the other compact ones, so a wide line at the bottom stays at the bottom. */
export function showWidget(layout: HomeLayout, id: WidgetId): HomeLayout {
  if (indexOf(layout, id) >= 0) return layout;
  const item: LayoutItem = { id, size: defaultSize(id) };
  const hidden = layout.hidden.filter((x) => x !== id);
  const lastCompact = layout.items.findLastIndex((x) => x.size === "compact");
  const items =
    item.size === "wide" || lastCompact < 0
      ? [...layout.items, item]
      : [...layout.items.slice(0, lastCompact + 1), item, ...layout.items.slice(lastCompact + 1)];
  return { ...layout, items, hidden };
}

/** Same blocks shown in the same order at the same sizes (the catalog order does not matter). */
export const sameLayout = (a: HomeLayout, b: HomeLayout): boolean =>
  a.items.length === b.items.length && a.items.every((x, i) => x.id === b.items[i]?.id && x.size === b.items[i]?.size);

// ---------- arrangement ----------

export type Placement = "left" | "right" | "full";

export type Block = { kind: "full"; item: LayoutItem } | { kind: "columns"; columns: LayoutItem[][] };

/**
 * How a wide screen shows the list. Wide blocks take the full width. A run of compact blocks between them is dealt out
 * left, right, left, right, so the list order reads like the page. A compact block with nobody beside it also takes
 * the full width. Narrow screens show the list one under another in its own order.
 *
 * A very wide screen deals a run out to more than two columns, `max` at most and never more than the run has blocks.
 */
export function arrange(items: LayoutItem[], max = 2): Block[] {
  const blocks: Block[] = [];
  let run: LayoutItem[] = [];
  const flush = () => {
    const [only] = run;
    if (run.length === 1 && only) blocks.push({ kind: "full", item: only });
    else if (run.length > 1) {
      const count = Math.min(max, run.length);
      blocks.push({ kind: "columns", columns: Array.from({ length: count }, (_, c) => run.filter((_, i) => i % count === c)) });
    }
    run = [];
  };
  for (const item of items) {
    if (item.size === "wide") {
      flush();
      blocks.push({ kind: "full", item });
    } else run.push(item);
  }
  flush();
  return blocks;
}

export function placements(items: LayoutItem[]): Map<WidgetId, Placement> {
  const map = new Map<WidgetId, Placement>();
  for (const block of arrange(items)) {
    if (block.kind === "full") map.set(block.item.id, "full");
    else {
      for (const [c, column] of block.columns.entries()) for (const x of column) map.set(x.id, c === 0 ? "left" : "right");
    }
  }
  return map;
}

// ---------- an editing session ----------

/** The Customize dialog edits a copy; every change can be taken back one step at a time until Done saves it. */
export interface LayoutSession {
  saved: HomeLayout;
  draft: HomeLayout;
  past: HomeLayout[];
}

export const startSession = (saved: HomeLayout): LayoutSession => ({ saved, draft: saved, past: [] });

export function applyChange(session: LayoutSession, next: HomeLayout): LayoutSession {
  if (next === session.draft) return session;
  return { ...session, draft: next, past: [...session.past, session.draft] };
}

export function undoChange(session: LayoutSession): LayoutSession {
  const previous = session.past.at(-1);
  return previous ? { ...session, draft: previous, past: session.past.slice(0, -1) } : session;
}

export const isDirty = (session: LayoutSession): boolean => !sameLayout(session.draft, session.saved);
