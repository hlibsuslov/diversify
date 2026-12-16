import type { EventCategory } from "@diversify/shared";
import type { EventLevel } from "@/lib/types";

/**
 * The system log has two independent filters, both single choice, both sent to the server as they are:
 *  - level: exactly that level (the server matches `level = ?`), not "that level and above";
 *  - category: what the entry is about, worked out by the server from its type and level (`eventCategory` in shared).
 * The Debug category is defined as "level is debug", so the two Debug choices select the same entries; they stay two
 * choices because they belong to two filters, and picking one never moves the other.
 */
export type LevelFilter = EventLevel | "all";
export type CategoryFilter = EventCategory | "all";

/** Most severe first. Level names are technical identifiers: they read the same in every language, as in the rows. */
export const LEVELS: EventLevel[] = ["error", "warn", "info", "debug"];
export const LEVEL_NAME: Record<EventLevel, string> = { error: "Error", warn: "Warn", info: "Info", debug: "Debug" };
export const CATEGORIES: EventCategory[] = ["financial", "system", "security", "debug"];

/**
 * Why a pair of filters can match nothing whatever is in the log: debug entries are all in the Debug category and the
 * Debug category holds nothing else. Null when the pair can match.
 */
export function impossiblePair(level: LevelFilter, category: CategoryFilter): "debugLevel" | "debugCategory" | null {
  if (level === "all" || category === "all") return null;
  if (level === "debug" && category !== "debug") return "debugLevel";
  if (level !== "debug" && category === "debug") return "debugCategory";
  return null;
}

const SECRET_KEY =
  /password|passphrase|secret|mnemonic|seed.?phrase|private.?key|api.?key|authorization|bearer|cookie|session.?token|access.?token|refresh.?token/i;
const HIDDEN = "••••";

/** A URL cut to its host, and bearer tokens and key-like query parameters masked: the same rule the server applies to error texts. */
function redactText(text: string): string {
  return text
    .replace(/https?:\/\/[^\s"'<>)]+/gi, (url) => {
      try {
        return new URL(url).host;
      } catch {
        return HIDDEN;
      }
    })
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${HIDDEN}`)
    .replace(/\b(api[-_]?key|apikey|token|key|secret)=([^&\s"']+)/gi, `$1=${HIDDEN}`);
}

/**
 * An entry's details as they may be shown: values under secret-sounding keys are hidden, and URLs (RPC endpoints often carry
 * a key in the path) are cut to their host. Addresses, amounts and ids stay as they are.
 */
export function redactDetails(value: unknown, key = ""): unknown {
  if (key && SECRET_KEY.test(key) && value !== null && value !== undefined && value !== "") return HIDDEN;
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redactDetails(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDetails(v, k)]));
  return value;
}
