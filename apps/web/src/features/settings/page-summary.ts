import { useMemo } from "react";
import type { Overview, Settings } from "@diversify/shared";
import { formatUsdWhole, timeAgo } from "@/lib/format";
import type { ApiKey } from "@/lib/types";
import { type Translate, useT } from "@/lib/i18n";
import { formatDuration } from "./deposits-form";
import { agentsState } from "./integrations-model";
import type { SettingsPageId } from "./settings-map";
import { checkedChains, type StatusInput } from "./settings-status";

type Summary = Partial<Record<SettingsPageId, string>>;

/**
 * One line of current state per page, for the phone's index: "Paper · $5,000 per swap", "2 keys · used 3h ago". A page
 * whose answer is not in yet has no line here and shows its description instead; nothing is guessed.
 */
export function usePageSummary(input: StatusInput): Summary {
  const t = useT();
  return useMemo(
    () => ({
      account: t("settings.shell.summary.account"),
      sources: t("settings.shell.summary.sources"),
      ...(input.settings.state === "ok" && tradingLines(t, input.settings.data)),
      ...(input.vault.state === "ok" && {
        security: t(input.vault.data.unlocked ? "settings.shell.summary.vaultUnlocked" : "settings.shell.summary.vaultLocked"),
      }),
      ...(input.keys.state === "ok" && { integrations: keysLine(t, input.keys.data) }),
      ...(input.telegram.state === "ok" && { notifications: t(`settings.shell.summary.${TELEGRAM[input.telegram.data.status]}`) }),
      ...(input.overview.state === "ok" && { connections: nodesLine(t, input.overview.data) }),
    }),
    [input, t],
  );
}

const TELEGRAM = { active: "tgActive", off: "tgOff", waiting_for_start: "tgWaiting", error: "tgError" } as const;

function tradingLines(t: Translate, s: Settings): Summary {
  const mode = t(s.tradingMode === "live" ? "mode.liveTag" : "mode.paperTag");
  const venues = Object.values(s.venues);
  return {
    trading:
      s.globalMaxTradeUsd === null
        ? t("settings.shell.summary.tradingNoLimit", { mode })
        : t("settings.shell.summary.trading", { mode, limit: formatUsdWhole(s.globalMaxTradeUsd) }),
    buying: t("settings.shell.summary.buying", { on: venues.filter((v) => v.enabled).length, total: venues.length }),
    crossChain: s.crossChain.enabled
      ? t("settings.shell.summary.crossChainOn", { usd: formatUsdWhole(s.crossChain.dailyTransferUsd) })
      : t("settings.shell.summary.crossChainOff"),
    deposits: t("settings.shell.summary.deposits", { age: formatDuration(t, s.maxDepositAgeSec) }),
  };
}

function keysLine(t: Translate, list: readonly ApiKey[]): string {
  const state = agentsState(list);
  const keys = t.plural("settings.shell.overview.keysCount", list.length);
  if (state.kind === "none") return t("settings.shell.summary.noKeys");
  return state.kind === "used" ? t("settings.shell.summary.keysUsed", { keys, ago: timeAgo(state.at) }) : t("settings.shell.summary.keysNever", { keys });
}

function nodesLine(t: Translate, overview: Overview): string {
  const checked = checkedChains(overview);
  return checked.length === 0
    ? t("settings.shell.summary.nodesUnknown")
    : t("settings.shell.summary.nodes", { ok: checked.filter((c) => c.healthy).length, total: checked.length });
}
