import type { Deposit, Execution } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import type { Figure } from "@/components/common/mascot-play";
import { VIBES } from "@/components/common/mascot-play";
import { begin, cued, idleAct, newActs, next, type Part, type Stage } from "@/components/common/page-scene";
import { activityScene, goesOn, goodNews, isFelt } from "@/features/activity/activity-scene";
import { portfolioScene } from "@/features/portfolio/portfolio-scene";
import { sectionScene, sectionTab, tokenSearch } from "@/features/strategies/section-scene";
import type { FeedItem } from "@/hooks/use-activity-feed";

const vibes: readonly Figure[] = VIBES;
/** What is played, film by film, when nothing new comes. */
const played = (part: Part, films: number): Figure[] => {
  const out: Figure[] = [];
  let stage: Stage = begin(part.arrives);
  for (let i = 0; i < films; i++) {
    out.push(stage.acts[0]);
    stage = next(stage, part.pastime, 0);
  }
  return out;
};

describe("a page's figure", () => {
  it("plays its arrival, then rests between what it passes the time with", () => {
    const films = played({ scene: "a", arrives: ["read", "glad"], pastime: "wait" }, 10);
    expect(films.slice(0, 2)).toEqual(["read", "glad"]);
    expect([films[2], films[3], films[5], films[6]]).toEqual(["rest", "rest", "rest", "rest"]);
    expect(vibes).toContain(films[4]);
    expect(films[7]).toBe("wait");
  });

  it("calms down when nobody has given it anything new for a while", () => {
    const share = (from: number) => Array.from({ length: 18 }, (_, i) => idleAct(from + i, "rest", "juggle", 0)).filter((f) => f === "rest").length / 18;
    expect(share(1)).toBeCloseTo(2 / 3);
    expect(share(25)).toBeGreaterThan(0.8);
  });

  it("starts anew with something new, but goes on with what it is doing already", () => {
    const idle = next(begin(["count"]), undefined, 0);
    expect(cued(idle, ["look"])).toEqual({ acts: ["look"], idled: 0, take: idle.take + 1 });
    const looks = cued(idle, ["look"]);
    expect(cued(looks, ["look"])).toEqual(looks);
  });

  it("arrives in another scene, and else plays the cue that changed", () => {
    const part = (scene: string, a: string, b: string): Part => ({
      scene,
      arrives: ["read"],
      cues: [
        { key: a, acts: ["look"] },
        { key: b, acts: ["read", "glad"] },
      ],
    });
    expect(newActs(part("x", "1", "1"), part("x", "1", "1"))).toBeNull();
    expect(newActs(part("x", "1", "1"), part("y", "2", "1"))).toEqual(["read"]);
    expect(newActs(part("x", "1", "1"), part("x", "2", "1"))).toEqual(["look"]);
    expect(newActs(part("x", "1", "1"), part("x", "1", "2"))).toEqual(["read", "glad"]);
  });
});

describe("portfolio", () => {
  it("counts once as you come, then stands still, and never looks at hidden amounts", () => {
    const calm = { scope: "any", empty: false, hidden: false };
    expect(portfolioScene(calm)).toMatchObject({ arrives: ["count"], doing: null, quiet: true });
    expect(portfolioScene({ ...calm, hidden: true }).doing).toEqual({ mood: "shy", still: true });
    expect(portfolioScene({ ...calm, empty: true, hidden: true })).toMatchObject({ arrives: ["look"], doing: null });
    // Shown again, it counts again; another strategy is looked at.
    expect(newActs(portfolioScene({ ...calm, hidden: true }), portfolioScene(calm))).toEqual(["count"]);
    expect(newActs(portfolioScene(calm), portfolioScene({ ...calm, scope: "s1" }))).toEqual(["look"]);
  });
});

describe("strategies, baskets, tokens", () => {
  const view = { tab: "strategies", on: 3, stopped: false, step: null, search: "" } as const;
  it("follows how many strategies are on", () => {
    expect(sectionScene(view).pastime).toBe("juggle");
    expect(sectionScene({ ...view, on: 1 })).toMatchObject({ arrives: ["rest"] });
    expect(sectionScene({ ...view, on: 1 }).pastime).toBeUndefined();
    expect(sectionScene({ ...view, on: 0 }).pastime).toBe("wait");
  });
  it("shows the step of a buy, and nothing of the kind once buying is stopped", () => {
    expect(sectionScene({ ...view, step: "sign" }).doing).toEqual({ mood: "sign" });
    expect(sectionScene({ ...view, step: "sign", stopped: true })).toMatchObject({ pastime: "wait", doing: null });
    expect(sectionScene({ ...view, step: "sign", tab: "baskets" }).doing).toBeUndefined();
  });
  it("looks with you when the search or a filter changes, not when a page is turned", () => {
    const tokens = (search: string) => sectionScene({ ...view, tab: "tokens", search: tokenSearch(search) });
    expect(newActs(tokens("?page=1"), tokens("?page=2&sort=price&token=eth:0x1"))).toBeNull();
    expect(newActs(tokens(""), tokens("?q=link"))).toEqual(["look"]);
    expect(tokens("?q=link").pastime).toBe("look");
    expect(tokens("").pastime).toBeUndefined();
  });
  it("knows the tab by its address", () => {
    expect(["/strategies", "/strategies/", "/strategies/baskets", "/strategies/tokens/"].map(sectionTab)).toEqual([
      "strategies",
      "strategies",
      "baskets",
      "tokens",
    ]);
  });
});

describe("activity", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
  const deposit = (d: Partial<Deposit>, ago = 1) => ({ kind: "deposit", at: at(ago), deposit: { id: "d", status: "confirmed", ...d } }) as FeedItem;
  const batch = (health: string, confirmed: number, total: number) =>
    ({ kind: "batch", at: at(1), batch: { id: "b", health, buys: { confirmed, total } } }) as FeedItem;
  const execution = (status: Execution["status"]) => ({ kind: "execution", at: at(1), execution: { id: "x", status } }) as FeedItem;
  const view = { view: "feed", items: [], transfers: [], filter: "", news: null, now } as const;

  it("is glad about good news only: a failure is mourned when it happens, not on every visit", () => {
    expect(goodNews(deposit({}))).toBe("resume");
    expect(goodNews(deposit({ lane: { moveId: null } }))).toBeNull();
    expect(goodNews(batch("completed", 3, 3))).toBe("happy");
    expect(goodNews(batch("completed", 1, 1))).toBe("glad");
    expect(goodNews(batch("completed", 2, 3))).toBe("glad");
    for (const health of ["partial", "failed", "stopped", "in_progress"]) expect(goodNews(batch(health, 1, 3))).toBeNull();
    expect(goodNews(execution("confirmed"))).toBe("glad");
    expect(goodNews(execution("failed"))).toBeNull();
  });

  it("reads as you come, then feels what the newest line says while it is news", () => {
    expect(activityScene({ ...view, items: [deposit({}), batch("completed", 3, 3)] }).arrives).toEqual(["read", "resume"]);
    expect(activityScene({ ...view, items: [deposit({}, 90)] }).arrives).toEqual(["read"]);
    expect(activityScene({ ...view, items: [batch("failed", 0, 3)] }).arrives).toEqual(["read"]);
  });

  it("reads what has just happened before it feels it", () => {
    const after = activityScene({ ...view, news: { mood: "sad", id: 1 } });
    expect(newActs(activityScene(view), after)).toEqual(["read", "sad"]);
    expect(newActs(after, after)).toBeNull();
    expect(isFelt("shy")).toBe(false);
  });

  it("looks when a filter changes and while nothing is found, and waits while something moves", () => {
    const filtered = activityScene({ ...view, filter: "failed" });
    expect(newActs(activityScene(view), filtered)).toEqual(["look"]);
    expect(filtered.pastime).toBe("look");
    expect(goesOn(execution("submitted"))).toBe(true);
    expect(activityScene({ ...view, items: [execution("confirmed"), execution("submitted")] }).pastime).toBe("wait");
    expect(activityScene({ ...view, items: [execution("confirmed")] }).pastime).toBeUndefined();
  });
});
