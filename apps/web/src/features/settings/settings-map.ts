import type { ComponentType, SVGProps } from "react";
import {
  ArrowDownToLineIcon,
  BellIcon,
  BotIcon,
  ChartCandlestickIcon,
  DatabaseIcon,
  GaugeIcon,
  LayoutGridIcon,
  RouteIcon,
  ServerIcon,
  ShieldCheckIcon,
  UserRoundIcon,
} from "lucide-react";
import type { Figure } from "@/components/common/mascot-play";
import type { MessageKey } from "@/lib/i18n";

/**
 * The one map of Settings: every page, its group in the sidebar, and the sections on it. The sidebar, the phone index, the
 * "On this page" rail, the search and the old-address redirects all read it, so a setting has one place and one address.
 */
export type SettingsPageId =
  "overview" | "trading" | "buying" | "crossChain" | "deposits" | "account" | "security" | "integrations" | "notifications" | "connections" | "sources";

export type SettingsGroupId = "trading" | "access" | "connections";

export interface SettingsAnchor {
  /** The element id on the page: `/settings/trading#limits`. */
  id: string;
  label: MessageKey;
  /** Extra words the search finds it by, in both languages. Never shown. */
  words?: string;
}

export interface SettingsPageDef {
  id: SettingsPageId;
  to: string;
  label: MessageKey;
  /** The page's own heading when it differs from its name in the sidebar: the overview is "Settings" where it stands alone. */
  title?: MessageKey;
  /** One line under the title. None on the overview, which says how things stand instead. */
  description?: MessageKey;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** What the mascot does beside the title, once, when you come. */
  mood: Figure;
  group: SettingsGroupId | null;
  sections: readonly SettingsAnchor[];
  words?: string;
}

export const SETTINGS_GROUPS: readonly { id: SettingsGroupId; label: MessageKey }[] = [
  { id: "trading", label: "settings.shell.groups.trading" },
  { id: "access", label: "settings.shell.groups.access" },
  { id: "connections", label: "settings.shell.groups.connections" },
];

export const SETTINGS_PAGES: readonly SettingsPageDef[] = [
  {
    id: "overview",
    to: "/settings",
    label: "settings.shell.pages.overview",
    title: "nav.settings",
    icon: LayoutGridIcon,
    mood: "rest",
    group: null,
    sections: [{ id: "appearance", label: "settings.account.appearanceTitle", words: "theme dark light language mascot тема мова маскот" }],
  },
  {
    id: "trading",
    to: "/settings/trading",
    label: "settings.shell.pages.trading",
    description: "settings.shell.desc.trading",
    icon: GaugeIcon,
    mood: "check",
    group: "trading",
    sections: [
      { id: "emergency-stop", label: "settings.shell.stop.title", words: "kill switch stop pause аварійна зупинка" },
      { id: "trading-mode", label: "settings.mode.title", words: "paper live real simulation режим папір наживо" },
      { id: "limits", label: "settings.form.limitsTitle", words: "max swap daily total cap usd ліміт денний" },
      { id: "gas", label: "settings.form.gasReserve", words: "gas fee native refill top up газ резерв поповнення" },
      { id: "rent", label: "settings.rent.title", words: "rent reclaim close empty token accounts sol оренда застава рахунки закрити повернення" },
      {
        id: "history",
        label: "settings.history.title",
        words: "delete remove wallet strategy keep erase statistics portfolio історія видалити стерти зберегти статистика",
      },
    ],
  },
  {
    id: "buying",
    to: "/settings/buying",
    label: "settings.shell.pages.buying",
    description: "settings.shell.desc.buying",
    icon: ChartCandlestickIcon,
    mood: "send",
    group: "trading",
    sections: [
      { id: "stock-buying", label: "settings.pricing.title", words: "stocks market hours premium price policy акції ринок" },
      { id: "venues", label: "settings.venues.title", words: "jupiter uniswap kyberswap dex exchange майданчики біржа" },
    ],
  },
  {
    id: "crossChain",
    to: "/settings/cross-chain",
    label: "settings.shell.pages.crossChain",
    description: "settings.shell.desc.crossChain",
    icon: RouteIcon,
    mood: "connect",
    group: "trading",
    sections: [{ id: "cross-chain", label: "settings.crossChain.title", words: "bridge lanes transfer usdc usdt міст мережі переказ" }],
  },
  {
    id: "deposits",
    to: "/settings/deposits",
    label: "settings.shell.pages.deposits",
    description: "settings.shell.desc.deposits",
    icon: ArrowDownToLineIcon,
    mood: "resume",
    group: "trading",
    sections: [
      { id: "deposits", label: "settings.form.depositsTitle", words: "age old ignore депозит вік" },
      { id: "confirmations", label: "settings.form.confirmationsTitle", words: "blocks finality підтвердження блоки" },
      { id: "test-tools", label: "settings.testTools", words: "simulate fake deposit тест симуляція" },
    ],
  },
  {
    id: "account",
    to: "/settings/account",
    label: "settings.nav.account",
    description: "settings.pages.account",
    icon: UserRoundIcon,
    mood: "hello",
    group: "access",
    sections: [
      { id: "identity", label: "settings.account.identityTitle", words: "address wallet адреса" },
      { id: "palettes", label: "theme.palettes", words: "theme colors colours appearance cobalt graphite jade iris тема кольори палітра вигляд" },
      { id: "sign-in-wallets", label: "account.signInWallets", words: "login вхід гаманці" },
      { id: "terminal", label: "settings.terminal.title", words: "cli command line code термінал" },
      { id: "sessions", label: "settings.account.sessionTitle", words: "sign out browsers вийти сеанси" },
    ],
  },
  {
    id: "security",
    to: "/settings/security",
    label: "settings.nav.security",
    description: "wallets.security.intro",
    icon: ShieldCheckIcon,
    mood: "shy",
    group: "access",
    sections: [
      { id: "vault-access", label: "wallets.security.accessTitle", words: "lock vault сховище" },
      { id: "recovery", label: "wallets.security.recoveryTitle", words: "seed phrase backup restore фраза резервна копія" },
      { id: "unlock", label: "wallets.security.unlockTitle", words: "master password passkey пароль ключ доступу" },
    ],
  },
  {
    id: "integrations",
    to: "/settings/integrations",
    label: "settings.shell.pages.integrations",
    description: "settings.shell.desc.integrations",
    icon: BotIcon,
    mood: "sign",
    group: "access",
    words: "integrations mcp інтеграції",
    sections: [
      { id: "api-keys", label: "settings.keys.title", words: "token secret scope read control admin full revoke ключі" },
      { id: "key-limits", label: "settings.shell.keyLimits.title", words: "send buy daily limit ліміт ключів" },
      {
        id: "connect",
        label: "settings.guide.title",
        words: "mcp claude codex cursor chatgpt gemini agent code ssh internet public door one-time агент код інтернет",
      },
    ],
  },
  {
    id: "notifications",
    to: "/settings/notifications",
    label: "settings.nav.notifications",
    description: "settings.pages.notifications",
    icon: BellIcon,
    mood: "login",
    group: "connections",
    sections: [
      { id: "telegram", label: "settings.telegram.title", words: "bot botfather бот телеграм" },
      { id: "reports", label: "settings.telegram.sendWhen", words: "daily summary events звіти підсумок" },
    ],
  },
  {
    id: "connections",
    to: "/settings/connections",
    label: "settings.shell.pages.connections",
    description: "settings.connections.description",
    icon: ServerIcon,
    mood: "look",
    group: "connections",
    words: "connections підключення",
    sections: [
      { id: "rpc", label: "settings.connections.rpcTitle", words: "node endpoint rpc вузол" },
      { id: "keys", label: "settings.connections.keysTitle", words: "api key jupiter uniswap relay pyth coingecko ключ сервісу" },
    ],
  },
  {
    id: "sources",
    to: "/settings/sources",
    label: "settings.sources.nav",
    description: "settings.sources.description",
    icon: DatabaseIcon,
    mood: "read",
    group: "connections",
    sections: [
      { id: "explorers", label: "settings.sources.explorersTitle", words: "etherscan solscan explorer оглядач" },
      { id: "checkers", label: "settings.sources.checksTitle", words: "contract check honeypot ai перевірка контракту" },
      { id: "market-data", label: "settings.form.marketTitle", words: "dexscreener token lists jupiter prices ринкові дані" },
    ],
  },
];

export const settingsPage = (id: SettingsPageId): SettingsPageDef => SETTINGS_PAGES.find((p) => p.id === id)!;

/** The page an address belongs to: the longest matching path, so `/settings` is only the overview. */
export function pageOfPath(pathname: string): SettingsPageDef | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/wallets/security") return settingsPage("security");
  return SETTINGS_PAGES.find((p) => p.to === path) ?? null;
}

/** Sections moved: the hash on the old Trading page decides which new page holds it. */
const FROM_TRADING: Record<string, string> = {
  "trading-mode": "/settings/trading",
  limits: "/settings/trading",
  gas: "/settings/trading",
  "stock-buying": "/settings/buying",
  venues: "/settings/buying",
  "cross-chain": "/settings/cross-chain",
};

/**
 * Where an address from before the redesign leads now, or null when it is current. The query and the hash are kept, so a link
 * printed by a terminal, an error's "fix it here" and a bookmark still land on the setting they named.
 */
export function legacyTarget(pathname: string, search = "", hash = ""): string | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  const name = hash.replace(/^#/, "").split("=")[0] ?? "";
  if (path === "/settings") {
    const to = FROM_TRADING[name];
    return to ? `${to}${search}${hash}` : null;
  }
  if (path === "/settings/account" && name === "appearance") return `/settings${search}#appearance`;
  if (path === "/settings/advanced") return `${name === "market-data" ? "/settings/sources" : "/settings/deposits"}${search}${hash}`;
  // Account no longer repeats the trading mode and the vault: their old anchors lead to the pages that own them.
  if (path === "/settings/account" && name === "vault") return `/settings/security${search}#vault-access`;
  if (path === "/settings/sources" && name === "rpc") return `/settings/connections${search}#rpc`;
  if (path === "/settings/integrations" && name === "integration-telegram") return `/settings/notifications${search}#telegram`;
  if (path === "/settings/integrations" && name === "hosted") return `/settings/integrations${search}#connect`;
  if (path === "/settings/integrations" && name === "integration-agents") return `/settings/integrations${search}#api-keys`;
  return null;
}

export interface SearchEntry {
  to: string;
  label: MessageKey;
  /** The page a section is on; absent for a page itself. */
  page?: MessageKey;
  icon: SettingsPageDef["icon"];
  words: string;
}

/** Every page and every section, in sidebar order: what the search lists. */
export function searchEntries(): SearchEntry[] {
  return SETTINGS_PAGES.flatMap((p) => [
    { to: p.to, label: p.label, icon: p.icon, words: p.words ?? "" },
    ...p.sections.map((s) => ({ to: `${p.to}#${s.id}`, label: s.label, page: p.label, icon: p.icon, words: s.words ?? "" })),
  ]);
}

/**
 * How well an entry answers what was typed, 0 when it doesn't: every typed word has to begin a word of the entry. Its own name
 * counts most, then the other words for it, then the page it is on.
 */
export function searchScore(typed: string, own: string, words: string, page = ""): number {
  const split = (text: string) =>
    text
      .toLowerCase()
      .split(/[\s,.;:/()&«»"-]+/)
      .filter(Boolean);
  const ranked = [split(own), split(words), split(page)];
  let score = 1;
  for (const word of split(typed)) {
    const at = ranked.findIndex((list) => list.some((w) => w.startsWith(word)));
    if (at < 0) return 0;
    score = Math.min(score, 1 - at * 0.3);
  }
  return score;
}
