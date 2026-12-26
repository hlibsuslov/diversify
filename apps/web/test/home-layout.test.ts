/**
 * Home's layout as saved in the browser: old records keep every position and size, hidden blocks stay hidden, damaged
 * text falls back to the default, and the editing session can be taken back step by step.
 */
import { describe, expect, it } from "vitest";
import {
  applyChange,
  arrange,
  DEFAULT_LAYOUT,
  hideWidget,
  isDirty,
  moveWidgetBy,
  moveWidgetTo,
  parseLayout,
  placements,
  readLayout,
  resizeWidget,
  sameLayout,
  showWidget,
  startSession,
  undoChange,
  WIDGET_IDS,
  type HomeLayout,
} from "../src/features/home/layout-model.ts";

const ids = (layout: HomeLayout) => layout.items.map((x) => `${x.id}:${x.size}`);

describe("reading a saved layout", () => {
  it("keeps an old record (no hidden list) exactly, and treats every other block of that time as hidden", () => {
    const old = {
      v: 1,
      items: [
        { id: "recent", size: "wide" },
        { id: "status", size: "wide" },
        { id: "holdings", size: "compact" },
      ],
    };
    const layout = readLayout(JSON.stringify(old));
    expect(ids(layout)).toEqual(["recent:wide", "status:wide", "holdings:compact"]);
    expect(new Set(layout.hidden)).toEqual(new Set(WIDGET_IDS.filter((id) => !["recent", "status", "holdings"].includes(id))));
    // Hidden by hand before: never put back on Home.
    expect(layout.items.some((x) => x.id === "deposits")).toBe(false);
  });

  it("keeps an unpaired compact block where it was (it takes the full row, as before)", () => {
    const layout = readLayout(
      JSON.stringify({
        v: 1,
        items: [
          { id: "status", size: "wide" },
          { id: "deposits", size: "compact" },
          { id: "network", size: "wide" },
        ],
      }),
    );
    expect(arrange(layout.items).map((b) => (b.kind === "full" ? b.item.id : "columns"))).toEqual(["status", "deposits", "network"]);
  });

  it("drops unknown blocks and repeats, and fixes a size the block does not have", () => {
    const layout = readLayout(
      JSON.stringify({
        v: 1,
        items: [
          { id: "portfolioTotal", size: "wide" },
          { id: "status", size: "compact" },
          { id: "status", size: "wide" },
          { id: "gas", size: "huge" },
          "junk",
          null,
        ],
        hidden: [...WIDGET_IDS.filter((id) => id !== "status" && id !== "gas"), "nope", "gas"],
      }),
    );
    expect(ids(layout)).toEqual(["status:wide", "gas:compact"]);
    expect(layout.hidden).toContain("deposits");
    expect(layout.hidden).not.toContain("gas");
    expect(layout.hidden).not.toContain("nope");
  });

  it("adds a block the record never knew: to Home if the default Home has it, otherwise to the catalog", () => {
    // A record written by this version, with "holdings" and "movers" missing from both lists (as if they were new).
    const record = {
      v: 1,
      items: [
        { id: "status", size: "wide" },
        { id: "deposits", size: "compact" },
        { id: "network", size: "wide" },
      ],
      hidden: WIDGET_IDS.filter((id) => !["status", "deposits", "network", "holdings", "movers"].includes(id)),
    };
    const layout = parseLayout(record);
    expect(layout && ids(layout)).toEqual(["status:wide", "deposits:compact", "holdings:compact", "network:wide"]);
    expect(layout?.hidden).toContain("movers");
  });

  it("gives the default for nothing saved, damaged text and foreign shapes, without throwing", () => {
    for (const text of [null, "", "{", "null", "42", '"x"', "[]", '{"v":2,"items":[]}', '{"v":1}', '{"v":1,"items":{}}']) {
      expect(readLayout(text)).toEqual(DEFAULT_LAYOUT);
    }
  });

  it("keeps a layout with nothing shown", () => {
    const layout = readLayout(JSON.stringify({ v: 1, items: [], hidden: WIDGET_IDS }));
    expect(layout.items).toEqual([]);
    expect(layout.hidden).toHaveLength(WIDGET_IDS.length);
  });

  it("reads back what it saves", () => {
    const edited = resizeWidget(moveWidgetTo(DEFAULT_LAYOUT, "recent", 1), "network", "compact");
    expect(readLayout(JSON.stringify(edited))).toEqual(edited);
  });

  it("lists every block exactly once across Home and the catalog", () => {
    const layout = readLayout(JSON.stringify({ v: 1, items: [{ id: "gas", size: "wide" }] }));
    const all = [...layout.items.map((x) => x.id), ...layout.hidden].sort();
    expect(all).toEqual([...WIDGET_IDS].sort());
  });
});

describe("editing", () => {
  it("moves a block to any position, clamped to the list", () => {
    expect(ids(moveWidgetTo(DEFAULT_LAYOUT, "recent", 1)).slice(0, 3)).toEqual(["status:wide", "recent:compact", "deposits:compact"]);
    expect(ids(moveWidgetTo(DEFAULT_LAYOUT, "status", 99)).at(-1)).toBe("status:wide");
    expect(moveWidgetBy(DEFAULT_LAYOUT, "status", -1)).toBe(DEFAULT_LAYOUT);
  });

  it("resizes only to a size the block has", () => {
    expect(resizeWidget(DEFAULT_LAYOUT, "status", "compact")).toBe(DEFAULT_LAYOUT);
    expect(placements(resizeWidget(DEFAULT_LAYOUT, "deposits", "wide").items).get("deposits")).toBe("full");
  });

  it("hides into the catalog and brings back without a duplicate, next to the other compact blocks", () => {
    const hidden = hideWidget(DEFAULT_LAYOUT, "holdings");
    expect(hidden.hidden).toContain("holdings");
    const back = showWidget(showWidget(hidden, "holdings"), "holdings");
    expect(back.items.filter((x) => x.id === "holdings")).toHaveLength(1);
    expect(back.hidden).not.toContain("holdings");
    expect(back.items.at(-1)?.id).toBe("network");
  });

  it("deals compact blocks left and right between wide ones", () => {
    const place = placements(DEFAULT_LAYOUT.items);
    expect([place.get("deposits"), place.get("holdings"), place.get("strategies"), place.get("recent")]).toEqual(["left", "right", "left", "right"]);
    expect(place.get("status")).toBe("full");
  });
});

describe("an editing session", () => {
  it("takes changes back one at a time, reset included, and knows when nothing changed", () => {
    let session = startSession(DEFAULT_LAYOUT);
    expect(isDirty(session)).toBe(false);
    session = applyChange(session, moveWidgetTo(session.draft, "recent", 1));
    session = applyChange(session, hideWidget(session.draft, "network"));
    expect(isDirty(session)).toBe(true);
    session = applyChange(session, DEFAULT_LAYOUT);
    expect(isDirty(session)).toBe(false);
    session = undoChange(session);
    expect(session.draft.items.some((x) => x.id === "network")).toBe(false);
    session = undoChange(undoChange(session));
    expect(sameLayout(session.draft, DEFAULT_LAYOUT)).toBe(true);
    expect(undoChange(session)).toBe(session);
  });
});

describe("a very wide Home", () => {
  it("deals the compact blocks into as many columns as there is room and blocks for", () => {
    const columns = (max: number) =>
      arrange(DEFAULT_LAYOUT.items, max).flatMap((b) => (b.kind === "columns" ? [b.columns.map((c) => c.map((x) => x.id))] : []));
    expect(columns(2)).toEqual([
      [
        ["deposits", "strategies"],
        ["holdings", "recent"],
      ],
    ]);
    expect(columns(4)).toEqual([[["deposits"], ["holdings"], ["strategies"], ["recent"]]]);
  });
});
