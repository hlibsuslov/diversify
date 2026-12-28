import { useId } from "react";
import { basketChains, type Basket, type ChainKey, CHAINS, RELAY_CHAINS, type Strategy, type Wallet } from "@diversify/shared";
import { CheckIcon, PlusIcon } from "lucide-react";
import { ChainLabel } from "@/components/common/chain-icon";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { chainShortName } from "@/features/wallets/chain-names";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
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
    <fieldset className="flex min-w-0 flex-col gap-2.5 border-t border-border/70 pt-4" aria-describedby={`${id}-help`} data-testid="deposit-chains">
      <legend className="float-left w-full text-sm font-medium">{t("strategies.source.alsoTitle")}</legend>
      <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(14rem,100%),1fr))] items-start gap-2.5">
        {options.map((c) => {
          const checked = draft.depositChains.includes(c);
          const lane = strategy?.lanes.find((l) => l.chain === c);
          const free = wallets.filter((w) => w.chain === c && w.use?.state === "free");
          const Mark = checked ? CheckIcon : PlusIcon;
          return (
            <div key={c} className={cn("min-w-0 rounded-xl border border-foreground/15 bg-foreground/4", checked && "bg-primary/10")}>
              <label
                htmlFor={`${id}-toggle-${c}`}
                className="relative flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-semibold transition-colors outline-none hover:bg-foreground/5 has-focus-visible:ring-2 has-focus-visible:ring-ring"
              >
                <input
                  id={`${id}-toggle-${c}`}
                  type="checkbox"
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  checked={checked}
                  onChange={(event) => toggle(c, event.target.checked)}
                  aria-describedby={checked ? `${id}-${c}` : undefined}
                />
                <ChainLabel chain={c} short size={24} className="gap-3" />
                <span className={cn("grid size-7 place-items-center rounded-full bg-foreground/10", checked && "bg-primary text-primary-foreground")}>
                  <Mark className="size-4" aria-hidden="true" />
                </span>
              </label>
              {checked && (
                <div id={`${id}-${c}`} className="flex min-w-0 flex-col gap-2 px-3 pb-3 text-sm">
                  {lane ? (
                    <span data-private className="px-1 font-mono" title={lane.address}>
                      {shortMiddle(lane.address, 8, 6)}
                    </span>
                  ) : free.length ? (
                    <Select
                      value={draft.depositWalletIds.find((w) => free.some((f) => f.id === w)) ?? ASSIGNED}
                      onValueChange={(v) => onChange({ depositWalletIds: pick(c, v === ASSIGNED ? null : v) })}
                    >
                      <SelectTrigger className="w-full min-w-0" aria-label={t("strategies.source.alsoAddress", { chain: chainShortName(c) })}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value={ASSIGNED}>{t("strategies.source.alsoAssigned")}</SelectItem>
                          {free.map((w) => (
                            <SelectItem key={w.id} value={w.id}>
                              <span className="truncate">{w.label}</span>
                              <span data-private className="shrink-0 font-mono text-xs">
                                {shortMiddle(w.address, 6, 4)}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : (
                    <span className="px-1 text-muted-foreground">{t("strategies.source.onSave")}</span>
                  )}
                  {basket && !basketChains(basket).includes(c) && (
                    <p className="px-1 text-muted-foreground tabular-nums">
                      <MoveText basket={basket} landed={c} />
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        {t("strategies.source.alsoHelp", { chain: buys.map(chainShortName).join(", ") })}
        {coins && ` ${t("strategies.source.alsoGas", { coins })}`}
        {strategy && adds && !strategy.laneTransfers && ` ${t("strategies.source.alsoTurnsOn")}`}
      </p>
    </fieldset>
  );
}
