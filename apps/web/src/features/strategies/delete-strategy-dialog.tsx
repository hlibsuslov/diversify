import { useState } from "react";
import { toast } from "sonner";
import { formatUnits, type ClosePotAction, type Strategy, type Wallet } from "@diversify/shared";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { NO_FRESH_ADDRESS, recipientOf, type RecipientChoice } from "@/features/wallets/convert-model";
import { useConvertPotPreview } from "@/hooks/use-convert";
import { useClosePreview, useCloseStrategy, useDeleteStrategy } from "@/hooks/use-strategies";
import { usePrimaryWallets, useWalletBalances, useWallets } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { CloseConvertOptions } from "./close-convert";
import { ChoiceCards } from "./strategy-ui";

type FundsChoice = "sweep" | "keep";

/** The mascot asks about a draft, which never had money. Closing any other strategy is about its money: no mascot there. */
const askedBy = (strategy: Strategy | null) => (strategy?.lifecycle === "draft" ? "guest" : undefined);

interface Props {
  strategy: Strategy | null;
  /**
   * The strategy's wallet when no other strategy uses it: whatever it holds is left without a strategy once this one is
   * gone, so the owner decides what happens to it. Undefined for a shared wallet, which another strategy still invests.
   */
  wallet: Wallet | undefined;
  onClose: () => void;
  /** Called after closing when the owner chose to sweep the wallet. */
  onSweep: (wallet: Wallet) => void;
}

/**
 * Removes a strategy from use. A draft (no money ever moved through it) is deleted. Any other is closed: its unsigned buys
 * are cancelled, its pot is released to the wallet or moved to another strategy on the same wallet, buys already sent settle,
 * and it is archived with its history. Nothing is sold and nothing is sent anywhere. When the money would be left on an
 * address no strategy uses, the owner can sweep it afterwards (Send opens).
 */
export function DeleteStrategyDialog({ strategy, wallet, onClose, onSweep }: Props) {
  const t = useT();
  const draft = strategy?.lifecycle === "draft";
  const remove = useDeleteStrategy();
  const close = useCloseStrategy();
  const preview = useClosePreview(strategy && !draft ? strategy.id : undefined);
  const primary = usePrimaryWallets();
  const primaryHere = primary.data?.primary.find((p) => p.chain === strategy?.chain) ?? null;
  // The strategy's own choice for its remaining money is preselected (return only where a primary wallet is set); the owner confirms.
  const [pot, setPot] = useState<string>(strategy?.onClose === "return_primary" ? "return_primary" : "release");
  const [choice, setChoice] = useState<FundsChoice | "">("");
  const keyed = wallet?.hasKey ? wallet : undefined;
  const balances = useWalletBalances(keyed?.id);
  const held = (balances.data ?? []).filter((b) => b.amount !== "0");
  const targets = preview.data?.transferTargets ?? [];
  // Balances that could not be read may hide money: ask rather than guess. Only when nothing else will invest it.
  const chosen = pot === "return_primary" && !primaryHere ? "release" : pot;
  const ask = keyed !== undefined && chosen === "release" && (balances.isError || held.length > 0);
  // Turning the pot into one asset that goes somewhere: the asset and the recipient are chosen here, and the plan is shown before closing.
  const strategyWallet = useWallets().data?.find((w) => w.id === strategy?.walletId);
  const [convertAsset, setConvertAsset] = useState<string | null>(null);
  const [convertChoice, setConvertChoice] = useState<RecipientChoice | null>(null);
  const converting = chosen === "convert_send";
  const convertTo = recipientOf(convertChoice, NO_FRESH_ADDRESS);
  const potInputs = (preview.data?.pot ?? []).filter((p) => !p.simulated).map((p) => ({ asset: p.asset, amount: "max" as const }));
  const convertPlan = useConvertPotPreview(
    converting && strategy && convertAsset && convertTo && potInputs.length > 0
      ? { walletId: strategy.walletId, strategyId: strategy.id, asset: convertAsset, to: convertTo, inputs: potInputs }
      : null,
  );
  const convertIncomplete = converting && (!convertAsset || !convertTo || !convertPlan.data);
  const potAction: ClosePotAction =
    converting && convertAsset && convertTo
      ? { action: "convert_send", asset: convertAsset, to: convertTo }
      : chosen === "release" || chosen === "return_primary" || chosen === "final_investment"
        ? { action: chosen }
        : { action: "transfer", strategyId: chosen };
  const decimals = (asset: string) => strategy?.state.pot.find((p) => p.asset === asset)?.decimals ?? null;

  return (
    <ConfirmDialog
      open={strategy !== null}
      onOpenChange={(o) => !o && onClose()}
      figure={askedBy(strategy)}
      title={t(draft ? "strategies.list.deleteTitle" : "strategies.close.title", { name: strategy?.name ?? "" })}
      description={t(draft ? "strategies.list.deleteDraftDesc" : "strategies.close.desc")}
      confirmLabel={t(draft ? "strategies.list.deleteConfirm" : "strategies.close.confirm")}
      variant="destructive"
      pending={remove.isPending || close.isPending}
      disabled={(!draft && !preview.data?.closable) || (keyed !== undefined && balances.isPending) || (ask && !choice) || convertIncomplete}
      onConfirm={async () => {
        if (!strategy) return;
        if (draft) {
          await remove.mutateAsync(strategy.id);
          toast.success(t("strategies.list.deleted"));
          return;
        }
        const res = await close.mutateAsync({ id: strategy.id, pot: potAction });
        toast.success(t(res.strategy.lifecycle === "archived" ? "strategies.close.archived" : "strategies.close.settling", { name: strategy.name }));
        if (res.conversion) toast.info(t.plural("convert.close.queued", res.conversion.executionIds.length));
        if (ask && choice === "sweep") onSweep(keyed);
      }}
    >
      {!draft && preview.data && (
        <div className="flex flex-col gap-3 text-sm">
          <ul className="flex flex-col gap-1 text-muted-foreground">
            {preview.data.pot.length > 0 ? (
              <li>
                {t("strategies.close.pot", {
                  amounts: preview.data.pot
                    .map((p) => {
                      const d = decimals(p.asset);
                      return `${d === null ? t("strategies.close.unknownAmount") : formatUnits(p.amount, d)} ${p.symbol ?? ""}`.trim();
                    })
                    .join(", "),
                })}
              </li>
            ) : (
              <li>{t("strategies.close.potEmpty")}</li>
            )}
            {preview.data.cancellable.length > 0 && <li>{t.plural("strategies.close.cancellable", preview.data.cancellable.length)}</li>}
            {preview.data.unsettled.length > 0 && <li>{t.plural("strategies.close.unsettled", preview.data.unsettled.length)}</li>}
            <li>{t("strategies.close.holdings")}</li>
          </ul>
          {preview.data.pot.length > 0 && (
            <ChoiceCards<string>
              value={chosen}
              onValueChange={setPot}
              label={t("strategies.close.potChoice")}
              columns={1}
              choices={[
                ...(primaryHere
                  ? [
                      {
                        value: "return_primary",
                        label: t("strategies.close.returnPrimary", { label: primaryHere.label ?? primaryHere.address.slice(0, 10) }),
                        hint: t("strategies.close.returnPrimaryHint"),
                      },
                    ]
                  : []),
                { value: "final_investment", label: t("strategies.close.finalInvestment"), hint: t("strategies.close.finalInvestmentHint") },
                ...(strategyWallet?.hasKey && potInputs.length > 0
                  ? [{ value: "convert_send", label: t("convert.close.option"), hint: t("convert.close.hint") }]
                  : []),
                { value: "release", label: t("strategies.close.release"), hint: t("strategies.close.releaseHint") },
                ...targets.map((target) => ({
                  value: target.strategyId,
                  label: t("strategies.close.transfer", { name: target.name }),
                  hint: t("strategies.close.transferHint"),
                })),
              ]}
            />
          )}
          {converting && strategyWallet && (
            <CloseConvertOptions
              wallet={strategyWallet}
              asset={convertAsset}
              onAsset={setConvertAsset}
              choice={convertChoice}
              onChoice={setConvertChoice}
              plan={convertPlan}
            />
          )}
        </div>
      )}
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
