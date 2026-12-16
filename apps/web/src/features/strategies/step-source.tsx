import { ArrowDownToLineIcon, QrCodeIcon, WalletIcon } from "lucide-react";
import { Link } from "react-router";
import type { ChainKey, Wallet } from "@diversify/shared";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { ChainIcon } from "@/components/common/chain-icon";
import { InfoHint } from "@/components/common/hint";
import { Notice } from "@/components/common/notice";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { percentValue, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { walletShare } from "./settings-form-model";
import { Step } from "./step-section";
import { sectionId } from "./strategy-form-nav";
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
    <Step id={sectionId("source")} title={t("strategies.source.title")} icon={ArrowDownToLineIcon}>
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
          <SettingRow
            id="s-wallet"
            label={t("strategies.source.wallet")}
            help={canChooseAddress ? undefined : t("strategies.source.walletLocked")}
            error={errors.walletId}
            layout="stack"
          >
            <Select value={draft.walletId} onValueChange={(walletId) => onChange({ walletId })}>
              <SelectTrigger
                id="s-wallet"
                size="xl"
                className="w-full"
                aria-invalid={Boolean(errors.walletId)}
                aria-describedby={describedBy("s-wallet", Boolean(errors.walletId), !canChooseAddress)}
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
          </SettingRow>
          <SettingRow id="s-percent" label={t("strategies.source.share")} labelExtra={<InfoHint term="pot" />} error={errors.percent} layout="stack">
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
              <InputGroup size="xl" className="w-28 shrink-0">
                <InputGroupInput
                  id="s-percent"
                  inputMode="decimal"
                  value={draft.percent}
                  onChange={(e) => onChange({ percent: e.target.value })}
                  aria-invalid={Boolean(errors.percent)}
                  aria-describedby={describedBy("s-percent", Boolean(errors.percent), false)}
                  className="tabular-nums"
                  autoComplete="off"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>%</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </div>
            {otherPercent > 0 && <WalletShareBar percent={percent} otherPercent={otherPercent} />}
          </SettingRow>
          {total > 100 && <Notice tone="warning" title={t("strategies.source.overbooked", { pct: formatPct(total, { digits: 1 }) })} />}
        </>
      )}
      <TriggerAssetsField chain={chain} draft={draft} error={errors.triggerMode} onChange={onChange} />
    </Step>
  );
}

/**
 * How the wallet's deposits are split once this share is saved: this strategy, the other running strategies on the wallet and what
 * is left, as one bar with the figures under it. Past 100% the bar is scaled to fit and the warning below says so.
 */
function WalletShareBar({ percent, otherPercent }: { percent: number; otherPercent: number }) {
  const t = useT();
  const share = walletShare(percent, otherPercent);
  const scale = 100 + share.over;
  const pct = (n: number) => formatPct(n, { digits: Number.isInteger(n) ? 0 : 1 });
  const parts = [
    { key: "mine", value: share.mine, tone: "bg-primary", label: t("strategies.source.thisStrategy") },
    ...(share.others > 0 ? [{ key: "others", value: share.others, tone: "bg-muted-foreground/50", label: t("strategies.source.otherStrategies") }] : []),
    { key: "free", value: share.free, tone: "bg-muted-foreground/15", label: t("strategies.source.left") },
  ];
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="flex h-2 gap-px overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${p.label} ${pct(p.value)}`).join(", ")}>
        {parts.map((p) => (
          <span key={p.key} className={p.tone} style={{ width: `${(p.value / scale) * 100}%` }} />
        ))}
      </div>
      <p aria-hidden="true" className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
        {parts.map((p) => (
          <span key={p.key} className="inline-flex items-center gap-1.5">
            <span className={cn("size-2 rounded-[2px]", p.tone)} />
            {p.label} {pct(p.value)}
          </span>
        ))}
      </p>
    </div>
  );
}
