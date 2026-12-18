import type { ReactNode } from "react";
import type { Basket, ChainKey, StockWait, Wallet } from "@diversify/shared";
import { Input } from "@/components/ui/input";
import { useT } from "@/lib/i18n";
import type { DeliveryFamily } from "./lane-model";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import type { StockContext } from "./step-stocks";
import { autoStrategyName } from "./strategy-summary";
import { SettingRow } from "./strategy-ui";

export interface StrategyFieldsProps {
  draft: StrategyDraft;
  /** What the form is compared with for the "edited" marks: the saved strategy, or the form as it opened. */
  baseline: StrategyDraft;
  errors: DraftErrors;
  wallets: Wallet[];
  baskets: Basket[];
  chain: ChainKey | undefined;
  /** The chain families the baskets the strategy may buy are on: a forwarding strategy sends to an address of each. */
  families: readonly DeliveryFamily[];
  otherPercent: number;
  stocks: StockContext;
  /** Why the saved strategy's stocks wait now (none for a new strategy): the premium limit's example uses its numbers. */
  stockWaits?: readonly StockWait[];
  /** Address choices: only a new strategy can start on a fresh address. It also decides its own start state here. */
  canChooseAddress: boolean;
  canDeriveAddress: boolean;
  newAddressChains: ChainKey[];
  gasTopUp: boolean;
  onChange: (patch: Partial<StrategyDraft>) => void;
  /** A row above the form about its draft (restored, older, changed in another tab). */
  notice?: ReactNode;
}

export function StrategyNameField({ draft, baskets, errors, onChange }: Pick<StrategyFieldsProps, "draft" | "baskets" | "errors" | "onChange">) {
  const t = useT();
  return (
    <SettingRow id="s-name" label={t("strategies.advanced.name")} error={errors.name} layout="stack">
      <Input
        id="s-name"
        size="xl"
        value={draft.name}
        maxLength={80}
        onChange={(e) => onChange({ name: e.target.value })}
        placeholder={autoStrategyName(draft, baskets)}
        aria-invalid={Boolean(errors.name)}
        aria-describedby={errors.name ? "s-name-error" : undefined}
        autoComplete="off"
      />
    </SettingRow>
  );
}
