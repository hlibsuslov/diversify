import type { ChainStatus, Overview, Settings, TelegramStatus, VaultStatus } from "@diversify/shared";
import type { ProviderView } from "@/hooks/use-providers";
import type { MessageKey } from "@/lib/i18n";
import type { ApiKey } from "@/lib/types";
import type { SettingsPageId } from "./settings-map";

/**
 * What Settings can say about itself, from the answers the panel already has. Three kinds, never mixed:
 * - attention: a fault the data proves (the stop is on, a venue waits for its key), worst first;
 * - hint: something optional that is not set up (Telegram): shown quietly, never counted as a fault;
 * - unchecked: a request that has no answer. It is "couldn't check", never "fine".
 */
export type Fetched<T> = { state: "loading" } | { state: "error" } | { state: "ok"; data: T };

export interface StatusInput {
  settings: Fetched<Settings>;
  telegram: Fetched<TelegramStatus>;
  keys: Fetched<readonly ApiKey[]>;
  providers: Fetched<ProviderView>;
  vault: Fetched<VaultStatus>;
  /** `/overview`, which the panel refreshes anyway: each chain's own report of its node, and how many strategies run. */
  overview: Fetched<Overview>;
}

export type Severity = "danger" | "warning";

export interface StatusItem {
  id: string;
  page: SettingsPageId;
  to: string;
  text: MessageKey;
  params?: Record<string, string | number>;
  /** One quiet line under it: what the fault means for buying. */
  detail?: MessageKey;
}
export interface AttentionItem extends StatusItem {
  severity: Severity;
}

const ok = <T>(f: Fetched<T>): T | null => (f.state === "ok" ? f.data : null);

function tradingFaults(s: Settings): AttentionItem[] {
  const out: AttentionItem[] = [];
  const live = s.tradingMode === "live";
  if (s.killSwitch)
    out.push({
      id: "stop",
      severity: "danger",
      page: "trading",
      to: "/settings/trading#emergency-stop",
      text: "settings.shell.attention.stopOn",
      detail: "settings.shell.attention.stopDetail",
    });
  if (s.globalMaxTradeUsd === 0 || s.globalDailyCapUsd === 0)
    out.push({ id: "zero-limit", severity: "warning", page: "trading", to: "/settings/trading#limits", text: "settings.shell.attention.zeroLimit" });
  if (live && s.globalMaxTradeUsd === null && s.globalDailyCapUsd === null)
    out.push({ id: "live-no-limit", severity: "warning", page: "trading", to: "/settings/trading#limits", text: "settings.shell.attention.liveNoLimit" });
  return out;
}

/** A venue the owner turned on that cannot run: the key the server ties to it is missing. Needs both answers. */
function venueFaults(s: Settings, providers: ProviderView): AttentionItem[] {
  const waiting = Object.entries(s.venues).filter(([venue, v]) => v.enabled && providers.items.some((i) => i.venue === venue && i.source === "none")).length;
  return waiting > 0
    ? [
        {
          id: "venue-key",
          severity: "warning",
          page: "buying",
          to: "/settings/buying#venues",
          text: "settings.shell.attention.venueKey",
          params: { count: waiting },
        },
      ]
    : [];
}

/** Transfers between chains are on and Relay, which makes them, has no key: it slows keyless ones from 2027-01-09 and ends them on 2027-02-23. */
function relayFaults(s: Settings, providers: ProviderView): AttentionItem[] {
  const keyless = providers.items.some((i) => i.id === "relay" && i.source === "none");
  if (!keyless || !s.crossChain.enabled || !s.crossChain.autoLanes) return [];
  return [{ id: "relay-key", severity: "warning", page: "connections", to: "/settings/connections#keys", text: "settings.shell.attention.relayKey" }];
}

function providerFaults(p: ProviderView): AttentionItem[] {
  const out: AttentionItem[] = [];
  const missing = p.items.filter((i) => i.required && i.source === "none").length;
  if (missing > 0)
    out.push({
      id: "provider-missing",
      severity: "warning",
      page: "connections",
      to: "/settings/connections",
      text: "settings.shell.attention.providerMissing",
      params: { count: missing },
    });
  if (p.restartRequired)
    out.push({ id: "restart", severity: "warning", page: "connections", to: "/settings/connections", text: "settings.shell.attention.restart" });
  return out;
}

/** Real networks that are on. A chain that was never checked has no report yet: it is neither answering nor failing. */
export const liveChains = (o: Overview): ChainStatus[] => o.chains.filter((c) => c.enabled && c.kind !== "mock");
export const checkedChains = (o: Overview): ChainStatus[] => liveChains(o).filter((c) => c.lastCheckedAt !== null && c.lastCheckedAt !== undefined);

/** A node that failed its last check, by the chain's own report in `/overview` (the dot on Home reads the same field). */
function nodeFaults(o: Overview): AttentionItem[] {
  return checkedChains(o)
    .filter((c) => !c.healthy)
    .map((c) => ({
      id: `node-${c.key}`,
      severity: "warning" as const,
      page: "connections" as const,
      to: "/settings/connections#rpc",
      text: "settings.shell.attention.nodeDown" as const,
      params: { chain: c.name },
      detail: "settings.shell.attention.nodeDetail" as const,
    }));
}

function vaultFaults(v: VaultStatus): AttentionItem[] {
  const out: AttentionItem[] = [];
  if (v.initialized && !v.unlocked)
    out.push({
      id: "vault-locked",
      severity: "warning",
      page: "security",
      to: "/settings/security",
      text: "settings.shell.attention.vaultLocked",
      detail: "settings.shell.attention.vaultDetail",
    });
  if (v.hasSeed && !v.seedBackedUp)
    out.push({ id: "seed", severity: "warning", page: "security", to: "/settings/security#recovery", text: "settings.shell.attention.seedNotBackedUp" });
  return out;
}

/** Faults the answers prove, the worst first; the order within one severity is the sidebar's. */
export function attentionItems(input: StatusInput): AttentionItem[] {
  const s = ok(input.settings);
  const p = ok(input.providers);
  const tg = ok(input.telegram);
  const v = ok(input.vault);
  const o = ok(input.overview);
  const all = [
    ...(s ? tradingFaults(s) : []),
    ...(s && p ? [...venueFaults(s, p), ...relayFaults(s, p)] : []),
    ...(v ? vaultFaults(v) : []),
    ...(tg?.status === "error"
      ? [
          {
            id: "telegram-error",
            severity: "warning" as const,
            page: "notifications" as const,
            to: "/settings/notifications#telegram",
            text: "settings.shell.attention.telegramError" as const,
          },
        ]
      : []),
    ...(o ? nodeFaults(o) : []),
    ...(p ? providerFaults(p) : []),
  ];
  return [...all.filter((i) => i.severity === "danger"), ...all.filter((i) => i.severity === "warning")];
}

/** Optional things that are not set up. Not faults: the engine works without them. */
export function hintItems(input: StatusInput): StatusItem[] {
  const tg = ok(input.telegram);
  const out: StatusItem[] = [];
  if (tg?.status === "off")
    out.push({ id: "telegram-off", page: "notifications", to: "/settings/notifications#telegram", text: "settings.shell.hints.telegramOff" });
  if (tg?.status === "waiting_for_start")
    out.push({ id: "telegram-waiting", page: "notifications", to: "/settings/notifications#telegram", text: "settings.shell.hints.telegramWaiting" });
  return out;
}

const SOURCES: readonly { key: keyof StatusInput; pages: readonly SettingsPageId[] }[] = [
  { key: "settings", pages: ["trading", "buying", "crossChain", "deposits", "sources"] },
  { key: "vault", pages: ["security"] },
  { key: "keys", pages: ["integrations"] },
  { key: "telegram", pages: ["notifications"] },
  { key: "providers", pages: ["connections"] },
  { key: "overview", pages: ["connections"] },
];

/** Pages whose state could not be read: their request failed. Loading is not listed, it is still on its way. */
export function uncheckedPages(input: StatusInput): SettingsPageId[] {
  return [...new Set(SOURCES.filter((s) => input[s.key].state === "error").flatMap((s) => s.pages))];
}

export type PageTone = Severity | "hint" | "unchecked";

/** The one mark a page gets in the sidebar: its worst fault, else "couldn't check", else a hint, else nothing. */
export function pageTones(input: StatusInput): Partial<Record<SettingsPageId, PageTone>> {
  const out: Partial<Record<SettingsPageId, PageTone>> = {};
  for (const h of hintItems(input)) out[h.page] = "hint";
  for (const p of uncheckedPages(input)) out[p] = "unchecked";
  for (const a of [...attentionItems(input)].reverse()) out[a.page] = a.severity;
  return out;
}
