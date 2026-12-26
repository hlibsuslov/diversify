import type { ChainKey } from "@diversify/shared";
import { useBaskets } from "@/hooks/use-baskets";
import { useStrategies } from "@/hooks/use-strategies";
import { investedFirst, notInvested } from "./send-model";

type Recipient = { walletId?: string };

/** What the strategies of a recipient wallet would do with the tokens being sent to it. */
export function useBoughtBy(chain: ChainKey, sent: readonly { asset: string; symbol: string }[]) {
  const strategies = useStrategies().data ?? [];
  const baskets = useBaskets().data ?? [];
  const assets = sent.map((p) => p.asset);
  const leftBy = (d: Recipient) => (d.walletId ? notInvested(strategies, baskets, { id: d.walletId, chain }, assets) : null);
  return {
    /** Wallets that buy with all of it come first. */
    first: <T extends Recipient>(list: readonly T[]) => investedFirst(list, leftBy),
    /** The symbols nothing there buys with. */
    not: (d: Recipient | null | undefined) => {
      const left = d ? (leftBy(d) ?? []) : [];
      return sent.filter((p) => left.includes(p.asset)).map((p) => p.symbol);
    },
  };
}
