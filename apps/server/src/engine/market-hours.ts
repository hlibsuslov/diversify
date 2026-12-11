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

export function isUsMarketOpen(at: Date = new Date()): boolean {
  const { day, weekday, minutes } = etParts(at);
  if (weekday === "Sat" || weekday === "Sun" || HOLIDAYS.has(day)) return false;
  const close = EARLY_CLOSE.has(day) ? 13 * 60 : 16 * 60;
  return minutes >= 9 * 60 + 30 && minutes < close;
}

/** "2026-12-14 14:30", the way the engine's messages give a time (UTC). */
export const utcMinute = (at: Date): string => at.toISOString().slice(0, 16).replace("T", " ");

/** Why a planned stock buy is waiting, shown with the execution. */
export const stockLegWaits = (opens: Date): string => `Waiting for the US market to open (stock leg): buys from ${utcMinute(opens)} UTC`;

/** Next session open after `from` (searches up to two weeks ahead). */
export function nextUsMarketOpen(from: Date = new Date()): Date {
  let t = new Date(Math.ceil(from.getTime() / 60_000) * 60_000);
  for (let i = 0; i < 14 * 24 * 4; i++) {
    if (isUsMarketOpen(t)) return t;
    t = new Date(t.getTime() + 15 * 60_000);
  }
  return t;
}
