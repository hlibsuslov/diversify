import { Link } from "react-router";
import type { ChainKey, Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { ChainIcon, ChainLabel } from "@/components/common/chain-icon";
import { InfoHint } from "@/components/common/hint";
import { Notice } from "@/components/common/notice";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { percentValue, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { walletShare } from "./settings-form-model";
import { Decision, Reveal } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { describedBy, SettingRow } from "./strategy-ui";
import { TriggerAssetsField } from "./trigger-assets-field";

interface Props {
  draft: StrategyDraft;
  usesLanes: boolean;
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
  panel?: boolean;
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * Where the money comes from: an address of its own that the server assigns (a new strategy's default) or, chosen by hand, a wallet it
 * may share; and which tokens pay for the buys.
 */
export function StepSource({
  draft,
  usesLanes,
  errors,
  chain,
  wallets,
  otherPercent,
  canChooseAddress,
  canDeriveAddress,
  chains,
  gasTopUp,
  panel = false,
  onChange,
}: Props) {
  const t = useT();
  const percent = percentValue(draft);
  const sliderValue = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const total = otherPercent + (draft.enabled && Number.isFinite(percent) ? percent : 0);
  const ownAddress = draft.addressMode === "new";
  const shared = wallets
    .find((w) => w.id === draft.walletId)
    ?.use?.strategies.map((x) => x.name)
    .join(", ");
  /** Said beside a wallet in the list: who has it (when its name doesn't say so already), or that it is free. */
  const holderOf = (w: Wallet) =>
    w.use?.state === "free"
      ? t("strategies.source.free")
      : w.use?.strategies
          .map((x) => x.name)
          .filter((n) => n !== w.label)
          .join(", ");
  const formColumns = panel ? "sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : undefined;
  return (
    <Decision
      id={sectionId("source")}
      title={t("strategies.source.title")}
      className={panel && !canChooseAddress ? "max-md:[&>header]:sr-only max-md:gap-3" : ""}
    >
      {canChooseAddress && !canDeriveAddress && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {t("strategies.source.needsPhrase")}
          <Link to="/keys" className="font-medium text-foreground underline underline-offset-2">
            {t("strategies.source.createOne")}
          </Link>
        </p>
      )}
      {ownAddress ? (
        <Reveal key="new" className="grid grid-cols-[repeat(auto-fit,minmax(min(17rem,100%),1fr))] items-end gap-3">
          <SettingRow
            id="s-network"
            label={t("strategies.source.network")}
            help={gasTopUp ? t("strategies.source.gasTopUp") : t("strategies.source.newAddressNote")}
            layout="stack"
          >
            <Select value={draft.newChain} onValueChange={(v) => onChange({ newChain: v as ChainKey })}>
              <SelectTrigger id="s-network" size="xl" className="w-full" aria-describedby="s-network-help">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {chains.map((key) => (
                    <SelectItem key={key} value={key}>
                      <ChainLabel chain={key} short size={20} />
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingRow>
          <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm sm:px-2">
            <p className="flex flex-col gap-0.5">
              <span className="font-medium">{t("strategies.source.addressLabel")}</span>
              <span className="text-muted-foreground first-letter:uppercase">{t("strategies.source.assigned")}</span>
            </p>
            {wallets.length > 0 && (
              <Button type="button" variant="link" className="px-0 text-link" onClick={() => onChange({ addressMode: "existing" })}>
                {t("strategies.source.chooseAnother")}
              </Button>
            )}
          </div>
        </Reveal>
      ) : (
        <Reveal key="existing" className="flex flex-col gap-3 sm:gap-5">
          <SettingRow
            id="s-wallet"
            label={t("strategies.source.wallet")}
            help={canChooseAddress ? shared && t("strategies.source.sharedNote", { names: shared }) : t("strategies.source.walletLocked")}
            error={errors.walletId}
            layout={panel ? "side" : "stack"}
            className={formColumns}
          >
            <Select value={draft.walletId} onValueChange={(walletId) => onChange({ walletId })}>
              <SelectTrigger
                id="s-wallet"
                size="xl"
                className="w-full"
                aria-invalid={Boolean(errors.walletId)}
                aria-describedby={describedBy("s-wallet", Boolean(errors.walletId), !canChooseAddress || Boolean(shared))}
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
                        {canChooseAddress && holderOf(w) && <span className="text-xs text-muted-foreground">· {holderOf(w)}</span>}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {canChooseAddress && canDeriveAddress && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="mt-2 h-auto p-0 text-sm"
                onClick={() => onChange({ addressMode: "new", ...(chain && { newChain: chain }) })}
              >
                {t("strategies.source.assign")}
              </Button>
            )}
          </SettingRow>
          <SettingRow
            id="s-percent"
            label={t("strategies.source.share")}
            labelExtra={<InfoHint term="pot" />}
            error={errors.percent}
            layout={panel ? "side" : "stack"}
            className={formColumns}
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
              <InputGroup size="xl" className="w-24 shrink-0">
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
        </Reveal>
      )}
      <TriggerAssetsField usesLanes={usesLanes} chain={chain} draft={draft} error={errors.triggerMode} onChange={onChange} />
    </Decision>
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
