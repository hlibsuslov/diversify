import { ArrowDownIcon, ArrowUpIcon, PlusIcon, RepeatIcon, ShoppingBasketIcon, XIcon } from "lucide-react";
import { Link } from "react-router";
import { CATCH_UP_PRESETS, type Basket, type CatchUpPreset, type ChainKey } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { InfoHint } from "@/components/common/hint";
import { WeightBar } from "@/features/baskets/weight-bar";
import { formatPct } from "@/lib/format";
import { useRich, useT } from "@/lib/i18n";
import type { Period } from "./rotation";
import { RotationNote } from "./rotation-timeline";
import { CATCH_UP_ORDER, catchUpPreset, type DraftErrors, type StrategyDraft } from "./strategy-draft";
import { Step } from "./step-section";
import { IntField } from "./step-fields";
import { ChoiceCards, describedBy, SettingRow, SegmentItem } from "./strategy-ui";

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  chain: ChainKey | undefined;
  /** Baskets on the wallet's chain. */
  baskets: Basket[];
  onChange: (patch: Partial<StrategyDraft>) => void;
}

export function StepAllocation({ draft, errors, chain, baskets, onChange }: Props) {
  const t = useT();
  const rich = useRich();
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
    <Step title={t("strategies.allocation.title")} description={t("strategies.settings.buyDesc")} icon={ShoppingBasketIcon}>
      {!chain ? (
        <p className="text-sm text-muted-foreground">{t("strategies.allocation.chooseWallet")}</p>
      ) : baskets.length === 0 ? (
        <Alert variant="info">
          <AlertDescription>
            {rich("strategies.allocation.noBaskets", {
              link: (
                <Link to="/strategies/baskets" className="font-medium underline underline-offset-2">
                  {t("strategies.allocation.createBasket")}
                </Link>
              ),
            })}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <ChoiceCards
            value={draft.allocMode}
            onValueChange={(allocMode) => onChange({ allocMode })}
            label={t("strategies.allocation.buy")}
            columns={2}
            choices={[
              { value: "basket", icon: ShoppingBasketIcon, label: t("strategies.allocation.oneBasket"), hint: t("strategies.settings.oneBasketHint") },
              { value: "rotation", icon: RepeatIcon, label: t("strategies.allocation.rotation"), hint: t("strategies.settings.rotationHint") },
            ]}
          />

          {draft.allocMode === "basket" ? (
            <SettingRow
              id="s-basket"
              label={t("strategies.allocation.basket")}
              labelExtra={<InfoHint term="basket" />}
              help={t("strategies.settings.basketHelp")}
              error={errors.basketId}
              layout="stack"
            >
              <div className="flex flex-col gap-3">
                <Select value={draft.basketId} onValueChange={(basketId) => onChange({ basketId })}>
                  <SelectTrigger
                    id="s-basket"
                    className="w-full"
                    aria-invalid={Boolean(errors.basketId)}
                    aria-describedby={describedBy("s-basket", Boolean(errors.basketId), true)}
                  >
                    <SelectValue placeholder={t("strategies.allocation.chooseBasket")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {baskets.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                          {b.sector ? ` · ${b.sector}` : ""}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {selected && (
                  <WeightBar chain={selected.chain} items={selected.items.map((i) => ({ token: i.token, bps: i.weightBps }))} size="sm" legendLimit={6} />
                )}
              </div>
            </SettingRow>
          ) : (
            <div className="flex flex-col gap-5">
              <div className="grid gap-5 sm:grid-cols-2">
                <SettingRow
                  label={<span id="period-label">{t("strategies.allocation.switchEvery")}</span>}
                  labelExtra={<InfoHint term="rotation" />}
                  help={t("strategies.settings.switchHelp")}
                  layout="stack"
                >
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={draft.rotationPeriod}
                    onValueChange={(v) => v && onChange({ rotationPeriod: v as Period })}
                    aria-labelledby="period-label"
                    className="w-full"
                  >
                    <SegmentItem value="day" className="flex-1">
                      {t("strategies.period.day")}
                    </SegmentItem>
                    <SegmentItem value="week" className="flex-1">
                      {t("strategies.period.week")}
                    </SegmentItem>
                    <SegmentItem value="month" className="flex-1">
                      {t("strategies.period.month")}
                    </SegmentItem>
                  </ToggleGroup>
                </SettingRow>
                <SettingRow
                  id="s-anchor"
                  label={t("strategies.allocation.starts")}
                  help={t("strategies.settings.startsHelp")}
                  error={errors.rotationAnchor}
                  layout="stack"
                >
                  <Input
                    id="s-anchor"
                    type="date"
                    value={draft.rotationAnchor}
                    onChange={(e) => onChange({ rotationAnchor: e.target.value })}
                    aria-invalid={Boolean(errors.rotationAnchor)}
                    aria-describedby={describedBy("s-anchor", Boolean(errors.rotationAnchor), true)}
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
                    <SelectTrigger className="w-full" aria-label={t("strategies.allocation.addToRotation")} aria-invalid={Boolean(errors.rotationBasketIds)}>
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
            </div>
          )}
        </>
      )}
    </Step>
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
