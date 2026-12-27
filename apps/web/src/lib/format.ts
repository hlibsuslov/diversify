import { getLocale, INTL_TAG, tNow, type Locale } from "@/lib/i18n";

const EM_DASH = "—";

/** Date formats keep the 24-hour, day-first layout the panel always had; only the month names change. */
const DATE_TAG: Record<Locale, string> = { en: "en-GB", uk: "uk-UA" };

/** One Intl formatter per language, built on first use. */
function perLocale<T>(make: (locale: Locale) => T): () => T {
  const cache = new Map<Locale, T>();
  return () => {
    const locale = getLocale();
    let formatter = cache.get(locale);
    if (!formatter) cache.set(locale, (formatter = make(locale)));
    return formatter;
  };
}

const currency = (locale: Locale, extra: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(INTL_TAG[locale], { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", ...extra });

const usd = perLocale((l) => currency(l, { maximumFractionDigits: 2 }));
const usdWhole = perLocale((l) => currency(l, { maximumFractionDigits: 0 }));
const usdCompact = perLocale((l) => currency(l, { notation: "compact", maximumFractionDigits: 2 }));
const integer = perLocale((l) => new Intl.NumberFormat(INTL_TAG[l], { maximumFractionDigits: 0 }));
const dateTime = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }));
const dateOnly = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "2-digit", month: "short", year: "numeric" }));
const dateUtc = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }));
const dayShort = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "2-digit", month: "short" }));
const clock = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { hour: "2-digit", minute: "2-digit", hour12: false }));
const dayLong = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { weekday: "short", day: "numeric", month: "long", timeZone: "UTC" }));
const dayLongYear = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }));
const dayUtc = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { day: "numeric", month: "short", timeZone: "UTC" }));
const monthUtc = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { month: "short", timeZone: "UTC" }));
const monthYearUtc = perLocale((l) => new Intl.DateTimeFormat(DATE_TAG[l], { month: "short", year: "numeric", timeZone: "UTC" }));
const fixed = (digits: number) => new Intl.NumberFormat(INTL_TAG[getLocale()], { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** Hand-built price text uses "." decimals; swap in the language's separator and put "$" where the language wants it. */
function usdText(text: string): string {
  return withDollar(getLocale() === "uk" ? text.replace(".", ",") : text);
}

/** Puts the dollar sign where the language wants it: "$25" in English, "25 $" in Ukrainian. */
export function withDollar(text: string): string {
  return getLocale() === "uk" ? `${text}\u00a0$` : `$${text}`;
}

export const dash = EM_DASH;

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  return usd().format(value);
}

/** A cost in USD that is never shown as zero when it is not: anything below a cent reads "< $0.01". */
export function formatFeeUsd(value: number | null | undefined): string {
  if (value !== null && value !== undefined && value > 0 && value < 0.01) return `< ${usdText("0.01")}`;
  return formatUsd(value);
}

/** A move's cost, often a few cents: under ten cents to a tenth of a cent ("$0.025"), so it is not rounded away. */
export function formatMoveCost(value: number): string {
  if (value >= 0.1 || value === 0) return formatUsd(value);
  return value < 0.001 ? `< ${usdText("0.001")}` : usdText(value.toFixed(3));
}

export function formatUsdWhole(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  return usdWhole().format(value);
}

export function formatCompactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  if (Math.abs(value) < 1000) return usd().format(value);
  return usdCompact().format(value);
}

const SUBSCRIPT = ["\u2080", "\u2081", "\u2082", "\u2083", "\u2084", "\u2085", "\u2086", "\u2087", "\u2088", "\u2089"];

/**
 * Token prices span many magnitudes. Sub-dollar values keep four significant digits; values below 0.0001 use
 * the compact "0.0\u2085 2778" form (subscript = count of zeros), which stays readable in narrow columns.
 */
export function formatPriceUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  if (value >= 1000) return usdWhole().format(value);
  if (value >= 1) return usd().format(value);
  if (value === 0) return usdText("0.00");
  if (value >= 0.0001) {
    const text = value.toPrecision(4).replace(/0+$/, "");
    return usdText(/\.\d$/.test(text) ? `${text}0` : text);
  }
  const [mantissa = "", exp = "0"] = value.toExponential(3).split("e");
  const zeros = -Number(exp) - 1;
  const subscript = String(zeros)
    .split("")
    .map((d) => SUBSCRIPT[Number(d)])
    .join("");
  return usdText(`0.0${subscript}${mantissa.replace(".", "").replace(/0+$/, "") || "0"}`);
}

export function formatInt(value: number | null | undefined): string {
  if (value === null || value === undefined) return EM_DASH;
  return integer().format(value);
}

export function formatPct(value: number | null | undefined, opts: { sign?: boolean; digits?: number } = {}): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  const { sign = false, digits = 2 } = opts;
  const text = fixed(digits).format(Math.abs(value));
  const prefix = value < 0 ? "−" : sign && value > 0 ? "+" : "";
  return `${prefix}${text}${getLocale() === "uk" ? "\u00a0%" : "%"}`;
}

/** A plain number with the language's decimal separator and a fixed count of decimals. */
export function formatDecimal(value: number, digits: number): string {
  return fixed(digits).format(value);
}

export const bpsToPct = (bps: number): number => bps / 100;
export const pctToBps = (pct: number): number => Math.round(pct * 100);

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return EM_DASH;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? EM_DASH : dateTime().format(d);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return EM_DASH;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? EM_DASH : dateOnly().format(d);
}

/** Hours and minutes in the viewer's time zone ("09:05"), for rows under a day header. */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return EM_DASH;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? EM_DASH : clock().format(d);
}

/** A calendar day (YYYY-MM-DD) as a header: "Mon 14 December", or "14 December 2025" when it is not this year. */
export function formatDayHeader(day: string, withYear: boolean): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return day;
  return (withYear ? dayLongYear() : dayLong()).format(d);
}

export function formatDay(day: string): string {
  const d = new Date(day);
  return Number.isNaN(d.getTime()) ? day : dayShort().format(d);
}

/** Calendar days (YYYY-MM-DD) as the server counted them, whatever the viewer's time zone: "13 Dec", "7 – 13 Dec". */
export const formatDays = (from: string, to = from): string =>
  from === to ? dayUtc().format(new Date(from)) : dayUtc().formatRange(new Date(from), new Date(to));

/** The same day with its year: "13 Dec 2026". */
export const formatDayOfYear = (day: string): string => dateUtc().format(new Date(day));

/** The month of a calendar day: "Dec", "Dec 2026". */
export const formatMonth = (day: string, withYear: boolean): string => (withYear ? monthYearUtc() : monthUtc()).format(new Date(day));

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return EM_DASH;
  const diff = Math.max(0, now - new Date(iso).getTime()) / 1000;
  if (diff < 45) return tNow("time.justNow");
  if (diff < 3600) return tNow("time.minutesAgo", { n: Math.round(diff / 60) });
  if (diff < 86_400) return tNow("time.hoursAgo", { n: Math.round(diff / 3600) });
  if (diff < 86_400 * 30) return tNow("time.daysAgo", { n: Math.round(diff / 86_400) });
  return formatDate(iso);
}

/** Compact age such as "5h", "12d", "1y 3mo" for pair creation times. */
export function formatAge(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return EM_DASH;
  const hours = Math.max(0, now - new Date(iso).getTime()) / 3_600_000;
  if (hours < 1) return tNow("time.ageUnderHour");
  if (hours < 48) return tNow("time.ageHours", { n: Math.floor(hours) });
  const days = hours / 24;
  if (days < 90) return tNow("time.ageDays", { n: Math.floor(days) });
  if (days < 365) return tNow("time.ageMonths", { n: Math.floor(days / 30) });
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  return months ? tNow("time.ageYearsMonths", { years, months }) : tNow("time.ageYears", { years });
}

export function shortMiddle(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** Relative time to a future moment ("in 4h"), falling back to a date for far-away times. */
export function timeUntil(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return EM_DASH;
  const diff = new Date(iso).getTime() - now;
  if (Number.isNaN(diff)) return EM_DASH;
  if (diff <= 0) return tNow("time.dueNow");
  const minutes = diff / 60_000;
  if (minutes < 60) return tNow("time.inMinutes", { n: Math.max(1, Math.round(minutes)) });
  if (minutes < 60 * 48) return tNow("time.inHours", { n: Math.round(minutes / 60) });
  if (minutes < 60 * 24 * 14) return tNow("time.inDays", { n: Math.round(minutes / 60 / 24) });
  return formatDate(iso);
}

/**
 * Normalizes a typed number to "1234.56" for parsing. Accepts a decimal comma ("0,5" → "0.5", as typed with a
 * Ukrainian keyboard) and spaces as thousands separators; a comma is a thousands separator only next to a dot
 * ("1,234.5") or when it groups exactly three digits after a non-zero lead ("1,000").
 */
export function normalizeDecimal(input: string): string {
  const v = input.trim().replace(/[\s  ']/g, "");
  if (v.includes(".")) return v.replace(/,/g, "");
  const parts = v.split(",");
  if (parts.length === 2 && !(/^[1-9]\d{0,2}$/.test(parts[0] ?? "") && /^\d{3}$/.test(parts[1] ?? ""))) return `${parts[0]}.${parts[1]}`;
  return v.replace(/,/g, "");
}
