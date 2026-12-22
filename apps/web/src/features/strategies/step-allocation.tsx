import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { Link } from "react-router";
import { CATCH_UP_PRESETS, laneShares, type Basket, type CatchUpPreset, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { InfoHint } from "@/components/common/hint";
import { Notice } from "@/components/common/notice";
import { WeightBar } from "@/features/baskets/weight-bar";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import type { Period } from "./rotation";
import { BasketSameCompany } from "@/features/baskets/same-company";
import { MoveForMe, SEND_SIZE, SendRows } from "./send-amounts";
import { RotationNote } from "./rotation-timeline";
import { CATCH_UP_ORDER, catchUpPreset, minDepositValue, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { Decision, Reveal } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { IntField } from "./step-fields";
import { describedBy, SettingRow, SegmentItem } from "./strategy-ui";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  chain: ChainKey | undefined;
  /** Baskets on the wallet's chain. */
  baskets: Basket[];
  onChange: (patch: Partial<StrategyDraft>) => void;
  /** The strategy moves nothing between chains, so the owner sends to each: said under the basket. */
  sends?: boolean;
  /** A strategy being created: it also offers the moves. */
  creating?: boolean;
}

export function StepAllocation({ draft, errors, chain, baskets, onChange, sends = false, creating = false }: Props) {
  const t = useT();
  const byId = new Map(baskets.map((b) => [b.id, b]));
  const selected = byId.get(draft.basketId);
  const available = baskets.filter((b) => !draft.rotationBasketIds.includes(b.id));
  const move = (i: number, by: -1 | 1) => {
    const next = [...draft.rotationBasketIds];
    const [item] = next.splice(i, 1);
    if (item) next.splice(i + by, 0, item);
    onChange({ rotationBasketIds: next });
  };

  return (
    <Decision
      id={sectionId("allocation")}
      title={t("strategies.allocation.title")}
      aside={
        chain &&
        baskets.length > 0 && (
          <SegmentedControl
            role="radiogroup"
            size="default"
            aria-label={t("strategies.allocation.buy")}
            value={draft.allocMode}
            onValueChange={(v) => onChange({ allocMode: v as StrategyDraft["allocMode"] })}
          >
            <SegmentedControlItem value="basket">{t("strategies.allocation.oneBasket")}</SegmentedControlItem>
            <SegmentedControlItem value="rotation">{t("strategies.allocation.rotation")}</SegmentedControlItem>
          </SegmentedControl>
        )
      }
    >
      {!chain ? (
        <p className="text-sm text-muted-foreground">{t("strategies.allocation.chooseWallet")}</p>
      ) : baskets.length === 0 ? (
        <Notice
          title={t("strategies.allocation.noBaskets")}
          actions={
            <Button variant="link" asChild>
              <Link to="/strategies/baskets">{t("strategies.allocation.createBasket")}</Link>
            </Button>
          }
        />
      ) : draft.allocMode === "basket" ? (
        <SettingRow id="s-basket" label={t("strategies.allocation.basket")} labelExtra={<InfoHint term="basket" />} error={errors.basketId} layout="stack">
          <div className="flex flex-col gap-3">
            <Select value={draft.basketId} onValueChange={(basketId) => onChange({ basketId })}>
              <SelectTrigger
                id="s-basket"
                size="xl"
                className="w-full"
                aria-invalid={Boolean(errors.basketId)}
                aria-describedby={describedBy("s-basket", Boolean(errors.basketId), false)}
              >
                <SelectValue placeholder={t("strategies.allocation.chooseBasket")} />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {baskets.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      <span className="truncate">{b.name}</span>
                      {b.sector && <span className="truncate text-muted-foreground">{b.sector}</span>}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {selected && (
              <WeightBar
                chain={selected.chain}
                items={selected.items.map((i) => ({ token: i.token, bps: i.weightBps, ...(i.chain && { chain: i.chain }) }))}
                size="sm"
                legendLimit={6}
              />
            )}
            {sends && !(creating && draft.laneTransfers) && <SendRows basket={selected} minDepositUsd={minDepositValue(draft)} />}
            {creating && <BasketSameCompany basket={selected} batchUsd={SEND_SIZE} />}
            {creating && selected && laneShares(selected).length > 1 && (
              <MoveForMe basket={selected} checked={draft.laneTransfers} onChange={(laneTransfers) => onChange({ laneTransfers })} />
            )}
          </div>
        </SettingRow>
      ) : (
        <Reveal className="flex flex-col gap-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <SettingRow
              label={<span id="period-label">{t("strategies.allocation.switchEvery")}</span>}
              labelExtra={<InfoHint term="rotation" />}
              layout="stack"
            >
              <SegmentedControl
                role="radiogroup"
                value={draft.rotationPeriod}
                onValueChange={(v) => onChange({ rotationPeriod: v as Period })}
                aria-labelledby="period-label"
                className="w-full"
              >
                <SegmentedControlItem value="day">{t("strategies.period.day")}</SegmentedControlItem>
                <SegmentedControlItem value="week">{t("strategies.period.week")}</SegmentedControlItem>
                <SegmentedControlItem value="month">{t("strategies.period.month")}</SegmentedControlItem>
              </SegmentedControl>
            </SettingRow>
            <SettingRow id="s-anchor" label={t("strategies.allocation.starts")} error={errors.rotationAnchor} layout="stack">
              <Input
                id="s-anchor"
                size="xl"
                type="date"
                value={draft.rotationAnchor}
                onChange={(e) => onChange({ rotationAnchor: e.target.value })}
                aria-invalid={Boolean(errors.rotationAnchor)}
                aria-describedby={describedBy("s-anchor", Boolean(errors.rotationAnchor), false)}
                className="tabular-nums"
              />
            </SettingRow>
          </div>
          <SettingRow
            label={t("strategies.allocation.basketsInOrder")}
            help={t("strategies.settings.orderHelp")}
            error={errors.rotationBasketIds}
            layout="stack"
          >
            <div className="flex flex-col gap-2">
              {draft.rotationBasketIds.length > 0 && (
                <ol className="flex flex-col divide-y rounded-xl border bg-background">
                  {draft.rotationBasketIds.map((id, i) => (
                    <li key={`${id}-${i}`} className="flex items-center gap-2 px-3 py-1 text-sm">
                      <span className="w-20 shrink-0 text-xs text-muted-foreground sm:w-24 sm:text-sm">
                        {t(`strategies.periodSlot.${draft.rotationPeriod}`, { n: i + 1 })}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{byId.get(id)?.name ?? t("strategies.card.deletedBasket")}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("strategies.allocation.moveEarlier", { name: byId.get(id)?.name ?? t("strategies.allocation.basketFallback") })}
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("strategies.allocation.moveLater", { name: byId.get(id)?.name ?? t("strategies.allocation.basketFallback") })}
                        disabled={i === draft.rotationBasketIds.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("strategies.allocation.removeFromRotation", {
                          name: byId.get(id)?.name ?? t("strategies.allocation.basketFallback"),
                        })}
                        onClick={() => onChange({ rotationBasketIds: draft.rotationBasketIds.filter((_, j) => j !== i) })}
                      >
                        <XIcon />
                      </Button>
                    </li>
                  ))}
                </ol>
              )}
              <Select
                value=""
                onValueChange={(id) => onChange({ rotationBasketIds: [...draft.rotationBasketIds, id] })}
                disabled={available.length === 0 || draft.rotationBasketIds.length >= 12}
              >
                <SelectTrigger
                  size="xl"
                  className="w-full"
                  aria-label={t("strategies.allocation.addToRotation")}
                  aria-invalid={Boolean(errors.rotationBasketIds)}
                >
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    <PlusIcon className="size-4" />
                    {available.length === 0 ? t("strategies.allocation.allInRotation") : t("strategies.allocation.addBasket")}
                  </span>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {available.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          </SettingRow>
          <RotationNote period={draft.rotationPeriod} anchor={draft.rotationAnchor} baskets={draft.rotationBasketIds.map((id) => byId.get(id))} />
        </Reveal>
      )}
    </Decision>
  );
}

/** How each batch is divided among the basket's tokens: by the weights, and how fast holdings catch up with them. */
export function BatchFields({ draft, errors, onChange }: Pick<Props, "draft" | "errors" | "onChange">) {
  const t = useT();
  const preset = catchUpPreset(draft.catchUpBps);
  return (
    <>
      <SettingRow
        label={<span id="catch-up-label">{t("strategies.batch.catchUp")}</span>}
        labelExtra={<InfoHint term="catchUp" />}
        help={preset ? t(`strategies.batch.copy.${preset}`) : t("strategies.batch.copyCustom", { pct: formatPct(draft.catchUpBps / 100, { digits: 0 }) })}
        layout="stack"
      >
        <ToggleGroup
          type="single"
          variant="outline"
          value={preset ?? ""}
          onValueChange={(v) => v && onChange({ catchUpBps: CATCH_UP_PRESETS[v as CatchUpPreset] })}
          aria-labelledby="catch-up-label"
          className="w-full"
        >
          {CATCH_UP_ORDER.map((p) => (
            <SegmentItem key={p} value={p} className="flex-1">
              {t(`strategies.batch.preset.${p}`)}
            </SegmentItem>
          ))}
        </ToggleGroup>
      </SettingRow>
      <SettingRow id="s-exec-mode" label={t("strategies.batch.executionMode")} help={t("strategies.help.executionMode")}>
        <Select value={draft.executionMode} onValueChange={(executionMode) => onChange({ executionMode: executionMode as StrategyDraft["executionMode"] })}>
          <SelectTrigger id="s-exec-mode" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="adaptive">{t("strategies.batch.mode.adaptive")}</SelectItem>
              <SelectItem value="instant">{t("strategies.batch.mode.instant")}</SelectItem>
              <SelectItem value="economy">{t("strategies.batch.mode.economy")}</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </SettingRow>
      <IntField
        id="s-max-assets"
        label={t("strategies.batch.mostTokens")}
        help={t("strategies.help.mostTokens")}
        placeholder={t("strategies.batch.mostTokensAuto")}
        value={draft.maxAssetsPerBuy}
        error={errors.maxAssetsPerBuy}
        onChange={(maxAssetsPerBuy) => onChange({ maxAssetsPerBuy })}
      />
    </>
  );
}
