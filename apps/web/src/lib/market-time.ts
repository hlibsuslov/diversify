import type { MarketPhase, ReferenceCoverage } from "@diversify/shared";
import { getLocale, INTL_TAG, tNow } from "@/lib/i18n";

const pad = (n: number) => String(n).padStart(2, "0");

/** "14:30 UTC"; with the weekday ("Mon 14:30 UTC") when that is not the UTC day of `now`. */
export function utcTimeText(at: Date, now: Date): string {
  const clock = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())} UTC`;
  if (at.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) return clock;
  const weekday = new Intl.DateTimeFormat(INTL_TAG[getLocale()], { weekday: "short", timeZone: "UTC" }).format(at);
  return `${weekday} ${clock}`;
}

/** A wait as "37 min", "2 h 37 min", "1 d 3 h": whole minutes rounded up, never "0 min". */
export function spanText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return tNow("time.span.minutes", { m: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? tNow("time.span.hoursMinutes", { h: hours, m: rest }) : tNow("time.span.hours", { h: hours });
  const days = Math.floor(hours / 24);
  const extra = hours % 24;
  return extra ? tNow("time.span.daysHours", { d: days, h: extra }) : tNow("time.span.days", { d: days });
}

/** How many configured sources price the share in a market phase (a closed market has none). */
export function pricedBy(phase: MarketPhase, coverage: ReferenceCoverage): number {
  switch (phase) {
    case "regular":
      return coverage.regular;
    case "pre":
    case "post":
      return coverage.extended;
    case "overnight":
      return coverage.overnight;
    case "closed":
      return 0;
    default: {
      const never: never = phase;
      return never;
    }
  }
}
