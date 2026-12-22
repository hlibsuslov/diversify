import { useId, type ReactNode } from "react";
import { toast } from "sonner";
import { laneShares, type Basket, type Strategy } from "@diversify/shared";
import { chainShortName } from "@/features/wallets/chain-names";
import { useLaneTransfers } from "@/hooks/use-strategies";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { MoveText, SendRows } from "./send-amounts";

/** A native radio with its row as the label; what the choice means sits under it, outside its name. */
function Mode({
  name,
  checked,
  disabled,
  onSelect,
  label,
  children,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
  label: string;
  children: ReactNode;
}) {
  const hint = useId();
  return (
    <div className={cn("rounded-lg border px-3 py-2.5", checked ? "border-primary/50 bg-primary/10" : "border-border/70")}>
      <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium">
        <input
          type="radio"
          name={name}
          checked={checked}
          disabled={disabled}
          onChange={onSelect}
          aria-describedby={hint}
          className="size-4 shrink-0 accent-primary"
        />
        {label}
      </label>
      <div id={hint} className="mt-1 ps-6.5 text-sm text-muted-foreground">
        {children}
      </div>
    </div>
  );
}

/**
 * Who carries money to the other chains, for one strategy with lanes (ADR 0005, 0011): the owner's switch as two choices, saved at
 * once (not part of the settings draft). The global switches in Settings › Cross-chain still apply. Nothing for a strategy on one chain.
 */
export function LaneTransfersSwitch({ strategy, baskets }: { strategy: Strategy; baskets: readonly Basket[] }) {
  const t = useT();
  const id = useId();
  const toggle = useLaneTransfers();
  if (strategy.lanes.length === 0) return null;
  const moves = toggle.isPending && toggle.variables ? toggle.variables.on : strategy.laneTransfers !== false;
  const ids = strategy.allocation.mode === "basket" ? [strategy.allocation.basketId] : strategy.allocation.basketIds;
  const basket = baskets.find((b) => ids.includes(b.id) && laneShares(b).length > 1);
  const waiting = strategy.state.lanes.flatMap((l) => {
    const usd = l.owed.reduce((sum, w) => sum + w.usd, 0);
    return usd > 0 ? [{ chain: l.chain, usd }] : [];
  });
  const choose = (on: boolean) =>
    toggle.mutateAsync({ id: strategy.id, on }).then(
      () => toast.success(t(on ? "strategies.laneSwitch.on" : "strategies.laneSwitch.off")),
      () => undefined,
    );
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 border-t border-border/70 pt-4" data-testid="lane-transfers-switch">
      <legend className="float-left mb-2 w-full text-sm font-medium">{t("strategies.laneSwitch.label")}</legend>
      <Mode name={id} checked={!moves} disabled={toggle.isPending} onSelect={() => void choose(false)} label={t("strategies.send.own")}>
        <SendRows basket={basket} minDepositUsd={strategy.minDepositUsd} />
        {/* Said while it can still be chosen: switching off changes what happens to money already waiting. */}
        {moves &&
          waiting.map((w) => (
            <p key={w.chain} className="mt-1">
              {t("strategies.laneSwitch.release", { usd: formatUsd(w.usd), chain: chainShortName(w.chain) })}
            </p>
          ))}
      </Mode>
      <Mode name={id} checked={moves} disabled={toggle.isPending} onSelect={() => void choose(true)} label={t("strategies.send.move")}>
        {basket ? <MoveText basket={basket} /> : t("strategies.laneSwitch.help")}
      </Mode>
    </fieldset>
  );
}
