import { ArrowDownToLineIcon, QrCodeIcon, TriangleAlertIcon, WalletIcon } from "lucide-react";
import { Link } from "react-router";
import type { ChainKey, Wallet } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { ChainIcon } from "@/components/common/chain-icon";
import { InfoHint } from "@/components/common/hint";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { percentValue, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { Step } from "./step-section";
import { ChoiceCards, describedBy, SettingRow } from "./strategy-ui";
import { TriggerAssetsField } from "./trigger-assets-field";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  chain: ChainKey | undefined;
  wallets: Wallet[];
  /** Share (percent) already used by other enabled strategies on the selected wallet. */
  otherPercent: number;
  /** New strategies can start on a fresh address; saved ones only change their wallet. */
  canChooseAddress: boolean;
  /** A recovery phrase exists, so addresses can be derived. */
  canDeriveAddress: boolean;
  /** Chains a new address can be created on. */
  chains: ChainKey[];
  /** Gas is refilled from deposits automatically. */
  gasTopUp: boolean;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/** Where the money comes from, which tokens pay for the buys and how much of it this strategy uses. */
export function StepSource({ draft, errors, chain, wallets, otherPercent, canChooseAddress, canDeriveAddress, chains, gasTopUp, onChange }: Props) {
  const t = useT();
  const percent = percentValue(draft);
  const sliderValue = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const total = otherPercent + (draft.enabled && Number.isFinite(percent) ? percent : 0);
  const ownAddress = draft.addressMode === "new";
  return (
    <Step title={t("strategies.source.title")} description={t("strategies.settings.depositsDesc")} icon={ArrowDownToLineIcon}>
      {canChooseAddress && (
        <div className="flex flex-col gap-2">
          <ChoiceCards
            value={draft.addressMode}
            onValueChange={(addressMode) => onChange({ addressMode })}
            label={t("strategies.source.addressLabel")}
            columns={2}
            choices={[
              {
                value: "new",
                icon: QrCodeIcon,
                label: t("strategies.source.newAddress"),
                hint: canDeriveAddress ? t("strategies.source.newAddressNote") : t("strategies.source.needsPhrase"),
                disabled: !canDeriveAddress,
              },
              { value: "existing", icon: WalletIcon, label: t("strategies.source.existing"), hint: t("strategies.settings.existingHint") },
            ]}
          />
          {!canDeriveAddress && (
            <Link to="/keys" className="self-start text-sm font-medium text-foreground underline underline-offset-2">
              {t("strategies.source.createOne")}
            </Link>
          )}
        </div>
      )}

      {ownAddress ? (
        <SettingRow
          label={t("strategies.source.network")}
          help={gasTopUp ? t("strategies.source.gasTopUp") : t("strategies.settings.networkHelp")}
          layout="stack"
        >
          <ChoiceCards
            value={draft.newChain}
            onValueChange={(newChain) => onChange({ newChain })}
            label={t("strategies.source.network")}
            compact
            choices={chains.map((key) => ({ value: key, label: chainShortName(key), leading: <ChainIcon chain={key} size={24} /> }))}
          />
        </SettingRow>
      ) : (
        <>
          <SettingRow id="s-wallet" label={t("strategies.source.wallet")} help={t("strategies.settings.walletHelp")} error={errors.walletId} layout="stack">
            <Select value={draft.walletId} onValueChange={(walletId) => onChange({ walletId })}>
              <SelectTrigger
                id="s-wallet"
                className="w-full"
                aria-invalid={Boolean(errors.walletId)}
                aria-describedby={describedBy("s-wallet", Boolean(errors.walletId), true)}
              >
                <SelectValue placeholder={t("strategies.source.chooseWallet")} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {wallets.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      <span className="flex items-center gap-2">
                        <ChainIcon chain={w.chain} size={14} />
                        {w.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {!canChooseAddress && <p className="mt-2 text-xs text-muted-foreground">{t("strategies.source.walletLocked")}</p>}
          </SettingRow>
          <SettingRow
            id="s-percent"
            label={t("strategies.source.share")}
            labelExtra={<InfoHint term="pot" />}
            help={t("strategies.settings.shareHelp")}
            error={errors.percent}
            layout="stack"
          >
            <div className="flex items-center gap-4">
              <Slider
                aria-label={t("strategies.source.shareAria")}
                min={0}
                max={100}
                step={0.5}
                value={[sliderValue]}
                onValueChange={([v]) => onChange({ percent: String(v ?? 0) })}
                className="flex-1"
              />
              <InputGroup className="w-24 shrink-0">
                <InputGroupInput
                  id="s-percent"
                  inputMode="decimal"
                  value={draft.percent}
                  onChange={(e) => onChange({ percent: e.target.value })}
                  aria-invalid={Boolean(errors.percent)}
                  aria-describedby={describedBy("s-percent", Boolean(errors.percent), true)}
                  className="tabular-nums"
                  autoComplete="off"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>%</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </div>
            {otherPercent > 0 && (
              <p className="mt-2 text-xs text-muted-foreground tabular-nums">
                {t("strategies.source.others", { pct: formatPct(otherPercent, { digits: 1 }) })}
              </p>
            )}
          </SettingRow>
          {total > 100 && (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>{t("strategies.source.overbooked", { pct: formatPct(total, { digits: 1 }) })}</AlertDescription>
            </Alert>
          )}
        </>
      )}
      <TriggerAssetsField chain={chain} draft={draft} error={errors.triggerMode} onChange={onChange} />
    </Step>
  );
}
