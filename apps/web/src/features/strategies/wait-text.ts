/** The engine's wait record in words (packages/shared, WaitCode). Null: no record, or one only its `reason` can say. */
import type { ChainKey, WaitRecord } from "@diversify/shared";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatDateTime, formatFeeUsd, formatPct, formatUsd } from "@/lib/format";
import type { Translate } from "@/lib/i18n";
import { feeBlock } from "./fee-block";

export function waitText(
  t: Translate,
  record: WaitRecord | null | undefined,
  { of, chain }: { of: "owed" | "pot"; chain: ChainKey },
): { text: string; saysAmount: boolean } | null {
  if (!record) return null;
  const block = of === "owed" ? feeBlock(record) : null;
  if (block)
    return {
      text: t("strategies.wait.feeWhy", {
        usd: formatUsd(block.usd),
        cost: formatFeeUsd(block.costUsd),
        costPct: formatPct(block.costPct),
        pct: formatPct(block.limitPct, { digits: 1 }),
      }),
      saysAmount: true,
    };
  const { code, haveUsd, needUsd, costUsd, limitPct, at } = record;
  const have = haveUsd === null ? null : formatUsd(haveUsd);
  const need = needUsd === null ? null : formatUsd(needUsd);
  const time = at === null ? null : formatDateTime(at);
  const plain = (text: string) => ({ text, saysAmount: false });
  switch (code) {
    case "size":
      if (have === null || need === null) return plain(t("strategies.wait.sizeUnknown"));
      return { text: t(of === "owed" ? "strategies.lanes.waitingBelow" : "strategies.wait.potSize", { have, need }), saysAmount: true };
    case "fee": {
      if (costUsd === null || limitPct === null) return plain(t("strategies.wait.feeUnknown"));
      const fee = t("strategies.wait.fee", { fee: formatFeeUsd(costUsd), pct: formatPct(limitPct, { digits: 1 }) });
      return plain(time ? `${fee}. ${t("strategies.wait.nextCheck", { time })}` : fee);
    }
    case "noRoute":
      return have === null ? plain(t("strategies.wait.noRoute")) : { text: t("strategies.lanes.never", { have }), saysAmount: true };
    case "off":
      return have === null ? plain(t("strategies.wait.off")) : { text: t("strategies.lanes.waitingOff", { have }), saysAmount: true };
    case "ready":
      return have === null ? plain(t("strategies.wait.ready")) : { text: t("strategies.wait.readyAmount", { have }), saysAmount: true };
    case "nextBuy":
      if (of === "pot") return plain(time ? t("strategies.wait.potNextBuy", { time }) : t("strategies.wait.potNextBuyUnknown"));
      return plain(time ? t("strategies.wait.nextBuy", { time }) : t("strategies.wait.nextBuyUnknown"));
    case "pot":
      return plain(
        need === null ? t("strategies.wait.potUnknown", { chain: chainShortName(chain) }) : t("strategies.wait.pot", { chain: chainShortName(chain), need }),
      );
    case "cap":
      return plain(time ? t("strategies.wait.capUntil", { time }) : t("strategies.wait.cap"));
    case "declined":
      return plain(time ? t("strategies.wait.declinedUntil", { time }) : t("strategies.wait.declined"));
    case "locked":
      return plain(t(of === "owed" ? "strategies.wait.locked" : "strategies.wait.potLocked"));
    case "provider":
      return plain(time ? t("strategies.wait.providerUntil", { time }) : t("strategies.wait.provider"));
    case "market":
      return plain(time ? t("strategies.wait.marketUntil", { time }) : t("strategies.wait.market"));
    case "cooldown":
      return plain(time ? t("strategies.wait.cooldownUntil", { time }) : t("strategies.wait.cooldown"));
    case "gas":
      return plain(time ? t("strategies.wait.gasUntil", { time }) : t("strategies.wait.gas"));
    case "stopped":
    case "paused":
    case "inTransitCap":
    case "approval":
    case "paper":
    case "wallet":
      return plain(t(`strategies.wait.${code}`));
    default:
      return null;
  }
}
