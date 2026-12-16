import type { TelegramNotifications, TelegramStatus } from "@diversify/shared";
import type { MessageKey } from "@/lib/i18n";

export type ReportKey = Exclude<keyof TelegramNotifications, "dailySummaryAtUtc">;

export interface ReportEvent {
  key: ReportKey;
  label: MessageKey;
  hint: MessageKey;
}

export interface ReportGroup {
  id: "money" | "buys" | "problems" | "summary";
  label: MessageKey;
  events: readonly ReportEvent[];
}

/**
 * What the bot can report, in the order money moves: funds come in, the strategy buys, something goes wrong, the day ends.
 * The groups follow the engine's own triggers (notify/telegram.ts onStream): "deposit"; "scheduler.batch" and confirmed or
 * paper-filled buys; failed or skipped buys and the gas check; the daily summary. A channel other than Telegram would
 * render the same groups with its own switches.
 */
export const REPORT_GROUPS: readonly ReportGroup[] = [
  {
    id: "money",
    label: "settings.reports.groupMoney",
    events: [{ key: "deposits", label: "settings.telegram.evDeposits", hint: "settings.telegram.evDepositsHint" }],
  },
  {
    id: "buys",
    label: "settings.reports.groupBuys",
    events: [
      { key: "batches", label: "settings.telegram.evBatches", hint: "settings.telegram.evBatchesHint" },
      { key: "confirmations", label: "settings.telegram.evConfirmations", hint: "settings.telegram.evConfirmationsHint" },
    ],
  },
  {
    id: "problems",
    label: "settings.reports.groupProblems",
    events: [
      { key: "failures", label: "settings.telegram.evFailures", hint: "settings.telegram.evFailuresHint" },
      { key: "lowGas", label: "settings.telegram.evLowGas", hint: "settings.telegram.evLowGasHint" },
    ],
  },
  {
    id: "summary",
    label: "settings.reports.groupSummary",
    events: [{ key: "dailySummary", label: "settings.telegram.dailySummary", hint: "settings.telegram.dailySummaryHint" }],
  },
];

const REPORT_KEYS: readonly ReportKey[] = REPORT_GROUPS.flatMap((g) => g.events.map((e) => e.key));

/** How many of the reports are switched on, counted from the saved choices (both Settings pages show this number). */
export function countReports(n: TelegramNotifications): { on: number; total: number } {
  return { on: REPORT_KEYS.filter((k) => n[k]).length, total: REPORT_KEYS.length };
}

/**
 * Whether the chosen reports actually reach someone. "Configured" is not "delivered": until a chat is bound nothing is sent,
 * and after a refused send the choices are kept but Telegram is not taking messages.
 */
export type Delivery = "off" | "notBound" | "failing" | "delivering";

export function deliveryOf(status: TelegramStatus): Delivery {
  switch (status.status) {
    case "off":
      return "off";
    case "waiting_for_start":
      return "notBound";
    case "error":
      return "failing";
    case "active":
      return status.boundUserId ? "delivering" : "notBound";
    default: {
      const never: never = status.status;
      return never;
    }
  }
}

/** The connection state in words, the same on Notifications and Integrations. */
export const TELEGRAM_STATUS = {
  off: { label: "settings.telegram.statusOff", tone: "neutral" },
  waiting_for_start: { label: "settings.telegram.statusWaiting", tone: "warning" },
  active: { label: "settings.telegram.statusActive", tone: "success" },
  error: { label: "settings.telegram.statusError", tone: "danger" },
} as const satisfies Record<TelegramStatus["status"], { label: MessageKey; tone: "neutral" | "warning" | "success" | "danger" }>;

/** "@name" whether or not the server kept the "@". */
export const handle = (u: string) => (u.startsWith("@") ? u : `@${u}`);

/** A typed username as the server stores it (normalizeUsername): no "@", no spaces, lower case. */
export const bareUsername = (u: string) => u.trim().replace(/^@/, "").toLowerCase();

/** "HH:MM" as the server takes it. */
export const isSummaryTime = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
