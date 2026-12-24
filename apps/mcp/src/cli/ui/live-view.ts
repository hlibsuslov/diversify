import { usd } from "../../format.ts";
import { duration, isOver, received, STEPS, stepsDone, stepWord, summaryLine, waitText, type LiveItem, type LiveLeg } from "../live.ts";
import type { Key, View } from "./screen.ts";
import { type Act, beside, MASCOT, mascot, type Mood, roomBeside } from "./mascot.ts";
import { bar, box, cut, pad, shimmer, SPIN, width, wrap, type Theme } from "./text.ts";
import { done, type Widget } from "./widgets.ts";

/** What the live screen draws from; the app keeps it current. */
export interface Scene {
  going: readonly LiveItem[];
  last: LiveItem | null;
  /** Since when a transaction is at its step (this computer's clock). */
  since: (executionId: string) => number | null;
  away: boolean;
  /** What is followed, when it is not everything. */
  about: string | null;
  /** What has just ended, for the moment it is celebrated or mourned. */
  over?: LiveItem | null;
  /** Since when the mascot does what (`director` in mascot.ts). */
  act?: (mood: Mood, now: number) => Act;
}

/** The step a transaction is at, as a line of five stops: behind, here, ahead. */
function track(t: Theme, leg: LiveLeg, moves: boolean, now: number): string {
  const at = stepsDone(leg.status);
  if (at === null) return t.dim(STEPS.map(() => "·").join("──"));
  const beat = moves && Math.floor(now / 400) % 2 === 1;
  return STEPS.map((_, i) => {
    const stop = i < at ? t.good("●") : i === at ? t.accent(beat ? "◉" : "○") : t.dim("○");
    if (i === STEPS.length - 1) return stop;
    // Money on its way: a light runs along the piece in front of the current stop.
    const run = i === at ? (moves ? Math.floor(now / 200) % 3 : -1) : -1;
    const line = i < at ? t.good("━━") : i === at ? [0, 1].map((x) => (x === run ? t.accent("━") : t.dim("─"))).join("") : t.dim("──");
    return stop + line;
  }).join("");
}

const markOf = (t: Theme, leg: LiveLeg, moves: boolean, now: number): string =>
  leg.status === "confirmed"
    ? t.good("✓")
    : leg.status === "failed"
      ? t.bad("✗")
      : ["skipped", "cancelled"].includes(leg.status)
        ? t.dim("–")
        : leg.status === "held"
          ? t.warn("‖")
          : t.accent(moves ? SPIN[Math.floor(now / 80) % SPIN.length]! : "◌");

function legLines(t: Theme, item: LiveItem, leg: LiveLeg, scene: Scene, columns: number, now: number): string[] {
  const name = pad(cut(leg.symbol ?? leg.token ?? leg.kind, 10), 10);
  const worth = leg.usdValue === null ? "" : usd(leg.usdValue);
  // Waiting is not doing: only a step under way moves.
  const moves = t.motion && item.state === "going";
  const head = `${markOf(t, leg, moves, now)} ${name} ${" ".repeat(Math.max(0, 9 - width(worth)))}${worth}  `;
  const wide = columns >= 72;
  const since = scene.since(leg.executionId);
  const busy = !["confirmed", "failed", "skipped", "cancelled", "held"].includes(leg.status);
  // The wait of the batch is this leg's when it names its token.
  const waits = busy && item.state === "waiting" && item.wait && (item.wait.token === null || item.wait.token === leg.token) ? waitText(item.wait, now) : null;
  const said =
    leg.status === "confirmed"
      ? t.good(received(leg) || "done")
      : waits
        ? t.warn(waits)
        : busy
          ? `${moves ? shimmer(t, stepWord(leg), now) : t.dim(stepWord(leg))}${since === null ? "" : t.dim(` ${Math.floor((now - since) / 1000)}s`)}`
          : leg.status === "failed"
            ? t.bad(stepWord(leg))
            : t.dim(stepWord(leg));
  const line = `${head}${wide ? `${track(t, leg, moves, now)}  ` : ""}${said}`;
  const why =
    leg.error && (leg.status === "failed" || leg.status === "held" || leg.status === "skipped") ? wrap(leg.error, columns - 4).map((l) => `  ${t.dim(l)}`) : [];
  return [cut(line, columns), ...why.slice(0, 3)];
}

/** One operation in its frame. The same drawing while it goes and, standing still, once it is over. */
export function itemView(t: Theme, item: LiveItem, scene: Pick<Scene, "since">, columns: number, now: number): string[] {
  const outer = Math.min(columns, 100);
  const inner = outer - 4;
  const over = isOver(item);
  const paint = !over ? t.accent : item.state === "done" ? t.good : item.state === "failed" ? t.bad : t.warn;
  const full: Scene = { going: [], last: null, away: false, about: null, since: scene.since };
  const lines = item.legs.flatMap((l) => legLines(t, item, l, full, inner, now));
  const took = duration(item.startedAt, over && item.finishedAt ? item.finishedAt : now);
  const finished = item.legs.filter(
    (l) => l.kind.endsWith("buy") && !["pending", "quoted", "simulated", "signed", "submitted", "held"].includes(l.status),
  ).length;
  const count = item.total ? `${item.bought} of ${item.total} bought` : "";
  const size = Math.min(24, Math.max(8, inner - 50));
  const wait = item.wait && (item.state === "waiting" || over) ? waitText(item.wait, now) : "";
  const progress = item.total
    ? [
        `${paint(pad(bar(finished / item.total, size), size).replaceAll(" ", t.colour ? "░" : "."))}  ${count}${t.dim(` · ${took}`)}`,
        ...(wait ? wrap(wait, inner).map((l) => t.warn(l)) : []),
      ]
    : [t.dim(took), ...(wait ? wrap(wait, inner).map((l) => t.warn(l)) : [])];
  const mode = item.mode === "live" ? t.bad(t.bold("LIVE")) : t.good("TEST");
  // Real or test comes first: a long name is cut, that never is.
  const title = [mode, t.bold(item.title), item.chain, ...(item.usdValue === null ? [] : [t.bold(usd(item.usdValue))])];
  const name = Math.max(12, inner - 2 - width(title.filter((_, i) => i !== 1).join(" · ")) - 3);
  title[1] = t.bold(cut(item.title, name));
  return box([...lines, ...(lines.length > 0 ? [""] : []), ...progress], outer, paint, title.join(t.dim(" · ")));
}

/** What the mascot does: the step of the transaction that moved last, or how things stand. A whole basket is danced for, one thing nodded at. */
export function moodOf(s: Pick<Scene, "going" | "away" | "over" | "since">): Mood {
  if (s.away) return "away";
  if (s.over) return s.over.state === "done" ? ((s.over.total ?? 0) > 1 ? "happy" : "glad") : s.over.state === "partial" ? "partial" : "sad";
  const busy = s.going.filter((i) => i.state === "going");
  if (busy.length === 0) return s.going.length > 0 ? "wait" : "rest";
  const steps: Partial<Record<LiveLeg["status"], Mood>> = { pending: "look", quoted: "check", simulated: "sign", signed: "send", submitted: "confirm" };
  const [leg] = busy
    .flatMap((i) => i.legs)
    .filter((l) => steps[l.status])
    .sort((a, b) => (s.since(b.executionId) ?? 0) - (s.since(a.executionId) ?? 0));
  return leg ? steps[leg.status]! : "confirm";
}

const DOING: Partial<Record<Mood, string>> = {
  look: "Getting a price",
  check: "Checking the quote",
  sign: "Signing",
  send: "Sending",
  confirm: "Waiting for the network",
  wait: "Waiting",
  glad: "Done",
  happy: "Done",
  partial: "Partly done",
  sad: "It did not work",
};

/** Whether the mascot has room in a window with nothing else in it. */
export const roomForMascot = (columns: number, rows: number): boolean => columns >= 60 && rows >= MASCOT.height + 4;

function greeting(t: Theme, s: Scene, mood: Mood, now: number, room: number): string[] {
  if (s.away) return [];
  const n = s.going.length;
  if (n === 0)
    return ["Nothing is being bought. A new buy shows up here by itself.", ...(s.last ? [`Last: ${summaryLine(s.last)}`] : [])]
      .flatMap((l) => wrap(l, room))
      .map((l) => t.dim(l));
  const word = DOING[mood] ?? "";
  const moves = s.going.some((i) => i.state === "going");
  return [moves ? shimmer(t, word, now) : t.dim(word), t.dim(`${n} under way`)];
}

/** Everything under way, the oldest first; what does not fit is counted. */
export function liveView(t: Theme, s: Scene, columns: number, rows: number, now: number): string[] {
  const pulse = t.motion && !s.away && s.going.some((i) => i.state === "going") && Math.floor(now / 700) % 2 === 1 ? t.dim("●") : t.good("●");
  const head = `${s.away ? t.warn("○") : pulse} ${t.bold("Live")}${s.about ? ` ${t.dim(cut(s.about, 40))}` : ""}${s.away ? t.warn("  the engine does not answer, trying again") : ""}`;
  const foot = t.dim("  Esc leaves; nothing stops by that");
  const mood = moodOf(s);
  const views = s.going.map((item) => itemView(t, item, s, columns, now));
  const fitting = (above: number): number => {
    let used = 0;
    const n = views.findIndex((v, i) => {
      used += v.length;
      return i > 0 && used > rows - above - 3;
    });
    return n < 0 ? views.length : n;
  };
  const [plain, tall] = [3, MASCOT.height + 2];
  // The mascot leaves first where there is little room: what is bought matters more.
  const art = roomForMascot(columns, rows) && tall + (views[0]?.length ?? 0) + 2 <= rows && fitting(tall) === fitting(plain);
  // The end of a buy: what came of it has just been said above, so one word goes with the mascot.
  const drawn = () => mascot(t, s.act?.(mood, now) ?? { mood, ms: 0 });
  if (s.over) {
    const word = (s.over.state === "done" ? t.good : t.warn)(DOING[mood]!);
    return art ? ["", ...beside(drawn(), ["", word], columns)] : ["", `  ${word}`];
  }
  const lines = art ? ["", ...beside(drawn(), ["", head, ...greeting(t, s, mood, now, roomBeside(columns)!)], columns), ""] : ["", head, ""];
  if (s.going.length === 0) {
    if (art) return [...lines, foot];
    lines.push(`  ${t.dim("Nothing is being bought. A new buy shows up here by itself.")}`);
    if (s.last) lines.push("", ...wrap(`Last: ${summaryLine(s.last)}`, columns - 4).map((l) => `  ${t.dim(l)}`));
    return [...lines, "", foot];
  }
  const shown = fitting(lines.length);
  lines.push(...views.slice(0, shown).flat());
  if (shown < s.going.length) lines.push(t.dim(`  and ${s.going.length - shown} more under way`));
  return [...lines, foot];
}

/** The live screen: stays until Esc. */
export function liveWidget(t: Theme, scene: () => Scene): Widget<void> {
  return {
    view: (columns, rows): View => ({ lines: liveView(t, scene(), columns, rows, Date.now()) }),
    key: (k: Key) => (k.name === "escape" || k.name === "q" || (k.ctrl && k.name === "c") ? done(undefined) : undefined),
  };
}
