/**
 * US equity regular session (NYSE/Nasdaq): 09:30–16:00 America/New_York on trading days.
 * Holidays and early closes from https://www.nyse.com/markets/hours-calendars — extend yearly.
 * Tokenized stocks trade 24/7 on DEXes, but outside the session their price has no anchor.
 */
const HOLIDAYS = new Set([
  // 2026
  "2026-01-01",
  "2026-01-19",
  "2026-02-16",
  "2026-04-03",
  "2026-05-25",
  "2026-06-19",
  "2026-07-03",
  "2026-09-07",
  "2026-11-26",
  "2026-12-25",
  // 2027
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-03-26",
  "2027-05-31",
  "2027-06-18",
  "2027-07-05",
  "2027-09-06",
  "2027-11-25",
  "2027-12-24",
]);
/** Sessions that end at 13:00 ET. */
const EARLY_CLOSE = new Set(["2026-11-27", "2026-12-24", "2027-11-26"]);

const ET = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

function etParts(at: Date): { day: string; weekday: string; minutes: number } {
  const p = Object.fromEntries(ET.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday!, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Where the US equity day is at a moment: the regular session, the pre-market before it, the after-hours after it, or closed. */
export type UsSession = "pre" | "regular" | "post" | "closed";

const PRE_OPEN = 4 * 60;
const REGULAR_OPEN = 9 * 60 + 30;
/** Extended trading: 04:00 to 20:00 New York; on an early-close day the after-hours runs 13:00 to 17:00. */
const POST_CLOSE = 20 * 60;
const EARLY_POST_CLOSE = 17 * 60;

export function usSessionAt(at: Date = new Date()): UsSession {
  const { day, weekday, minutes } = etParts(at);
  if (weekday === "Sat" || weekday === "Sun" || HOLIDAYS.has(day)) return "closed";
  const early = EARLY_CLOSE.has(day);
  const close = early ? 13 * 60 : 16 * 60;
  if (minutes >= PRE_OPEN && minutes < REGULAR_OPEN) return "pre";
  if (minutes >= REGULAR_OPEN && minutes < close) return "regular";
  if (minutes >= close && minutes < (early ? EARLY_POST_CLOSE : POST_CLOSE)) return "post";
  return "closed";
}

export const isUsMarketOpen = (at: Date = new Date()): boolean => usSessionAt(at) === "regular";

/** A weekday that is not an exchange holiday, from its New York date ("2026-12-17"). */
function tradingDay(day: string): boolean {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !HOLIDAYS.has(day);
}

/** The New York date after `day`. */
function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * The overnight session (20:00 to 04:00 New York) that leads into a trading day: Sunday evening to Thursday night, not into a
 * holiday. Tokenized-stock issuers that trade 24/5 (xStocks: tradingHoursMode "TwentyFourFive", a period "overnight") keep
 * pricing the share then; the regular exchanges don't.
 */
export function usOvernightAt(at: Date = new Date()): boolean {
  const { day, minutes } = etParts(at);
  if (usSessionAt(at) !== "closed") return false;
  if (minutes >= POST_CLOSE) return tradingDay(nextDay(day));
  if (minutes < PRE_OPEN) return tradingDay(day);
  return false;
}

/** Where the US equity day is, with the overnight session told apart from a market that is closed (weekends, holidays, 17:00–20:00 on an early close). */
export type MarketPhase = UsSession | "overnight";

export function marketPhaseAt(at: Date = new Date()): MarketPhase {
  const session = usSessionAt(at);
  return session === "closed" && usOvernightAt(at) ? "overnight" : session;
}

/** The first minute after `from` where the market phase differs from the one at `from`: when "closed until …" ends. */
export const nextMarketPhaseChange = (from: Date = new Date()): Date => {
  const now = marketPhaseAt(from);
  return firstMinuteWhere(new Date(from.getTime() + 60_000), (t) => marketPhaseAt(t) !== now);
};

/** Whether the regular session or an extended one (pre-market, after-hours) is running. */
export const isUsExtendedOpen = (at: Date = new Date()): boolean => usSessionAt(at) !== "closed";

/** "2026-12-14 14:30", the way the engine's messages give a time (UTC). */
export const utcMinute = (at: Date): string => at.toISOString().slice(0, 16).replace("T", " ");

/** Why a planned stock buy is waiting, shown with the execution. */
export const stockLegWaits = (opens: Date): string => `Waiting for the US market to open (stock leg): buys from ${utcMinute(opens)} UTC`;

/**
 * The first minute at or after `from` where `wanted` holds (searches up to two weeks ahead; the last minute searched when none does).
 * Coarse steps find the window, then the exact minute it starts at is found by stepping back.
 */
export function firstMinuteWhere(from: Date, wanted: (at: Date) => boolean): Date {
  const first = new Date(Math.ceil(from.getTime() / 60_000) * 60_000);
  const STEP = 15 * 60_000;
  let t = first;
  for (let i = 0; i < 14 * 24 * 4 && !wanted(t); i++) t = new Date(t.getTime() + STEP);
  while (t.getTime() - 60_000 >= first.getTime() && wanted(new Date(t.getTime() - 60_000))) t = new Date(t.getTime() - 60_000);
  return t;
}

/** Next regular session open after `from`. */
export const nextUsMarketOpen = (from: Date = new Date()): Date => firstMinuteWhere(from, isUsMarketOpen);

/** Next minute an extended session (pre-market, after-hours) or the regular one is running, from `from`. */
export const nextUsExtendedOpen = (from: Date = new Date()): Date => firstMinuteWhere(from, isUsExtendedOpen);
