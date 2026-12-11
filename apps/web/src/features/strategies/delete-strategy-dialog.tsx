import { useState } from "react";
import { toast } from "sonner";
import type { Strategy, Wallet } from "@diversify/shared";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { useDeleteStrategy } from "@/hooks/use-strategies";
import { useWalletBalances } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { ChoiceCards } from "./strategy-ui";

type FundsChoice = "sweep" | "keep";

interface Props {
  strategy: Strategy | null;
  /**
   * The strategy's wallet when no other strategy uses it: whatever it holds is left without a strategy once this one is
   * gone, so the owner decides what happens to it. Undefined for a shared wallet, which another strategy still invests.
   */
  wallet: Wallet | undefined;
  onClose: () => void;
  /** Called after the delete when the owner chose to sweep the wallet. */
  onSweep: (wallet: Wallet) => void;
}

/**
 * Deletes a strategy. The server only removes the strategy: its wallet, key and money stay. When that money would be
 * left on an address no strategy uses, the owner picks first: sweep it (Send opens after the delete) or keep it there.
 */
export function DeleteStrategyDialog({ strategy, wallet, onClose, onSweep }: Props) {
  const t = useT();
  const remove = useDeleteStrategy();
  const [choice, setChoice] = useState<FundsChoice | "">("");
  const keyed = wallet?.hasKey ? wallet : undefined;
  const balances = useWalletBalances(keyed?.id);
  const held = (balances.data ?? []).filter((b) => b.amount !== "0");
  // Balances that could not be read may hide money: ask rather than guess.
  const ask = keyed !== undefined && (balances.isError || held.length > 0);

  return (
    <ConfirmDialog
      open={strategy !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t("strategies.list.deleteTitle", { name: strategy?.name ?? "" })}
      description={t("strategies.list.deleteDesc")}
      confirmLabel={t("strategies.list.deleteConfirm")}
      destructive
      pending={remove.isPending}
      disabled={(keyed !== undefined && balances.isPending) || (ask && !choice)}
      onConfirm={async () => {
        if (!strategy) return;
        await remove.mutateAsync(strategy.id);
        toast.success(t("strategies.list.deleted"));
        if (ask && choice === "sweep") onSweep(keyed);
      }}
    >
      {ask && (
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            {held.length > 0
              ? t("strategies.list.fundsLeft", { label: keyed.label, assets: held.map((b) => b.symbol).join(", ") })
              : t("strategies.list.fundsUnknown", { label: keyed.label })}
          </p>
          <ChoiceCards<FundsChoice>
            value={choice}
            onValueChange={setChoice}
            label={t("strategies.list.fundsChoice")}
            columns={1}
            choices={[
              { value: "sweep", label: t("strategies.list.fundsSweep"), hint: t("strategies.list.fundsSweepHint") },
              { value: "keep", label: t("strategies.list.fundsKeep"), hint: t("strategies.list.fundsKeepHint") },
            ]}
          />
        </div>
      )}
    </ConfirmDialog>
  );
}
