import type { UseQueryResult } from "@tanstack/react-query";
import type { ConvertPreview, Wallet } from "@diversify/shared";
import { TokenPicker } from "@/components/common/token-picker";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import type { RecipientChoice } from "@/features/wallets/convert-model";
import { PlanSummary, RecipientPicker } from "@/features/wallets/convert-parts";
import { useT } from "@/lib/i18n";

/**
 * Closing a strategy and turning its pot into one asset that goes somewhere: the asset, the recipient (this wallet, the primary wallet,
 * another of your wallets or an address-book address: a new address needs the master password, which a close doesn't ask for), and what
 * the pot's conversion would do right now. An input that fails the engine's checks is not converted: it stays on the wallet.
 */
export function CloseConvertOptions({
  wallet,
  asset,
  onAsset,
  choice,
  onChoice,
  plan,
}: {
  wallet: Wallet;
  asset: string | null;
  onAsset: (asset: string) => void;
  choice: RecipientChoice | null;
  onChoice: (choice: RecipientChoice) => void;
  plan: UseQueryResult<ConvertPreview>;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-4 rounded-lg border p-3">
      <Field>
        <FieldLabel>{t("convert.into")}</FieldLabel>
        <TokenPicker chain={wallet.chain} value={asset} onChange={onAsset} allowNative placeholder={t("convert.pickAsset")} />
      </Field>
      <Field>
        <FieldLabel>{t("convert.to")}</FieldLabel>
        <RecipientPicker wallet={wallet} choice={choice} onChoice={onChoice} />
      </Field>
      {plan.isFetching && !plan.data && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Spinner /> {t("convert.previewing")}
        </p>
      )}
      {plan.isError && <FieldError role="alert">{plan.error instanceof Error ? plan.error.message : t("convert.previewFailed")}</FieldError>}
      {plan.data && (
        <>
          <PlanSummary plan={plan.data} />
          {!plan.data.ready && <p className="text-sm text-muted-foreground">{t("convert.close.someStay")}</p>}
        </>
      )}
    </div>
  );
}
