import type { MessageKey } from "@/lib/i18n";

/**
 * The in-app how-to pages (/help/:topic): a title, one line on what it is for, 3–6 steps. The words live in i18n
 * (help.topics.<key>); `back` is where the way back leads when the page was opened directly.
 */
export const HELP_TOPICS = [
  { id: "rpc", key: "rpc", steps: 5, back: "/settings/connections" },
  { id: "service-keys", key: "serviceKeys", steps: 5, back: "/settings/connections" },
  { id: "telegram", key: "telegram", steps: 6, back: "/settings/notifications" },
  { id: "ai-agents", key: "aiAgents", steps: 6, back: "/settings/integrations" },
  { id: "hosted-apps", key: "hostedApps", steps: 5, back: "/settings/integrations" },
  { id: "explorers", key: "explorers", steps: 5, back: "/settings/sources" },
  { id: "backup", key: "backup", steps: 5, back: "/wallets/security" },
  { id: "gas", key: "gas", steps: 5, back: "/wallets" },
  { id: "strategy-settings", key: "strategySettings", steps: 5, back: "/strategies" },
] as const;

export type HelpTopicId = (typeof HELP_TOPICS)[number]["id"];
export type HelpTopic = (typeof HELP_TOPICS)[number];

export function findTopic(id: string | undefined): HelpTopic | undefined {
  return HELP_TOPICS.find((topic) => topic.id === id);
}

export function topicText(topic: HelpTopic, part: "title" | "summary"): MessageKey {
  return `help.topics.${topic.key}.${part}`;
}

export function stepKeys(topic: HelpTopic): MessageKey[] {
  return Array.from({ length: topic.steps }, (_, i) => `help.topics.${topic.key}.s${i + 1}` as MessageKey);
}

/**
 * Where "Back" leads: the page the help was opened from (router state, same-origin path only), else the topic's settings page.
 */
export function backTarget(state: unknown, topic: HelpTopic | undefined, fallback = "/settings"): string {
  const from = (state as { from?: unknown } | null)?.from;
  if (typeof from === "string" && from.startsWith("/") && !from.startsWith("//") && !from.startsWith("/help")) return from;
  return topic?.back ?? fallback;
}
