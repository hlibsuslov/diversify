import { useId } from "react";
import { basketChains, type Basket, type ChainKey, CHAINS, RELAY_CHAINS, type Strategy, type Wallet } from "@diversify/shared";
import { ChainLabel } from "@/components/common/chain-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { chainShortName } from "@/features/wallets/chain-names";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { draftBasket, MoveText } from "./send-amounts";
import type { StrategyDraft } from "./strategy-draft";

/** The address the engine picks, as a choice of the list. */
const ASSIGNED = "assigned";

/** The chains a strategy on `home` may take deposits on besides those its baskets buy on; one already chosen stays on the list. */
export function depositChoices(home: ChainKey | undefined, enabled: readonly ChainKey[], baskets: readonly Basket[], chosen: readonly ChainKey[]): ChainKey[] {
  const relay: readonly ChainKey[] = RELAY_CHAINS;
  if (!home || !relay.includes(home)) return [];
  const buys = new Set(baskets.flatMap(basketChains));
  return relay.filter((c) => c !== home && (chosen.includes(c) || (enabled.includes(c) && !buys.has(c))));
}

interface Props {
  draft: StrategyDraft;
  chain: ChainKey | undefined;
  chains: readonly ChainKey[];
  wallets: readonly Wallet[];
  baskets: readonly Basket[];
  /** The saved strategy; none while one is being created. */
  strategy: Strategy | undefined;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * Other networks the strategy takes USDT and USDC on (ADR 0031), each with an address of its own: the engine's pick, or a free wallet
 * the owner names. What lands there is moved to the chains the strategy buys on, so choosing one turns its moves on.
 */
export function DepositChainsField({ draft, chain, chains, wallets, baskets, strategy, onChange }: Props) {
  const t = useT();
  const id = useId();
  const ids = draft.allocMode === "basket" ? [draft.basketId] : draft.rotationBasketIds;
  const picked = baskets.filter((b) => ids.includes(b.id));
  const options = depositChoices(chain, chains, picked, draft.depositChains);
  // The other addresses come from the same recovery phrase: a strategy on an imported key can't have them.
  const phrase = draft.addressMode === "new" || wallets.find((w) => w.id === draft.walletId)?.keySource === "seed";
  if (!chain || !phrase || options.length === 0) return null;
  const basket = draftBasket(baskets, draft);
  const buys = picked.length > 0 ? [...new Set(picked.flatMap(basketChains))] : [chain];
  const coins = [...new Set(draft.depositChains.map((c) => CHAINS[c].nativeSymbol))].join(", ");
  const adds = draft.depositChains.some((c) => !strategy?.depositChains.includes(c));
  const pick = (on: ChainKey, walletId: string | null) => [
    ...draft.depositWalletIds.filter((w) => wallets.find((x) => x.id === w)?.chain !== on),
    ...(walletId ? [walletId] : []),
  ];
  const toggle = (on: ChainKey, checked: boolean) =>
    onChange({
      depositChains: checked ? [...draft.depositChains, on] : draft.depositChains.filter((c) => c !== on),
      depositWalletIds: pick(on, null),
    });
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border/70 pt-4" aria-describedby={`${id}-help`} data-testid="deposit-chains">
      <legend className="float-left mb-1 w-full text-sm font-medium">{t("strategies.source.alsoTitle")}</legend>
      {options.map((c) => {
        const checked = draft.depositChains.includes(c);
        const lane = strategy?.lanes.find((l) => l.chain === c);
        const free = wallets.filter((w) => w.chain === c && w.use?.state === "free");
        return (
          <div key={c} className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              <label htmlFor={`${id}-${c}`} className="flex min-h-9 min-w-40 cursor-pointer items-center gap-2.5 text-sm">
                <Checkbox id={`${id}-${c}`} checked={checked} onCheckedChange={(v) => toggle(c, v === true)} />
                <ChainLabel chain={c} short />
              </label>
              {checked && lane && (
                <span data-private className="font-mono text-xs text-muted-foreground" title={lane.address}>
                  {shortMiddle(lane.address, 6, 4)}
                </span>
              )}
              {checked && !lane && free.length > 0 && (
                <Select
                  value={draft.depositWalletIds.find((w) => free.some((f) => f.id === w)) ?? ASSIGNED}
                  onValueChange={(v) => onChange({ depositWalletIds: pick(c, v === ASSIGNED ? null : v) })}
                >
                  <SelectTrigger className="w-full min-w-0 sm:w-64" aria-label={t("strategies.source.alsoAddress", { chain: chainShortName(c) })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value={ASSIGNED}>{t("strategies.source.alsoAssigned")}</SelectItem>
                      {free.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {w.label} · {shortMiddle(w.address, 6, 4)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              )}
            </div>
            {checked && basket && !basketChains(basket).includes(c) && (
              <p className="ps-6.5 text-sm text-muted-foreground tabular-nums">
                <MoveText basket={basket} landed={c} />
              </p>
            )}
          </div>
        );
      })}
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {t("strategies.source.alsoHelp", { chain: buys.map(chainShortName).join(", ") })}
        {coins && ` ${t("strategies.source.alsoGas", { coins })}`}
        {strategy && adds && !strategy.laneTransfers && ` ${t("strategies.source.alsoTurnsOn")}`}
      </p>
    </fieldset>
  );
}
