import { useMemo } from "react";
import { CheckIcon, ClockIcon } from "lucide-react";
import { RadioGroup } from "radix-ui";
import type { PricingPolicy, StockWait } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useMarketClock } from "@/hooks/use-market";
import { normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { isRecommendedPolicy, livePremium, nextBuyOf, nextBuyText, POLICY_ORDER, premiumExample, SAFEST_POLICIES, type NextBuy } from "./policy-model";
import type { DraftErrors, StrategyDraft } from "./strategy-draft";
import { PercentField } from "./step-fields";
import { Decision } from "./step-section";
import { sectionId } from "./strategy-form-nav";
import { SettingRow } from "./strategy-ui";

/** What the selected basket(s) contain: drives the tokenized-stocks section. */
export interface StockContext {
  hasStocks: boolean;
  mixed: boolean;
}

interface CardProps {
  policy: PricingPolicy;
  next: NextBuy | null;
  /** Still waiting for the market status: a line of its own says so. */
  pending: boolean;
  now: Date;
}

/**
 * One pricing policy as a card of a radio group: its plain name, when it buys and what it costs in speed or safety; the selected
 * one also says what protects the price. The last line is live: when the next stock buy could run under that policy right now.
 */
function PolicyCard({ policy, next, pending, now }: CardProps) {
  const t = useT();
  const key = `stock-policy-${policy}`;
  return (
    <RadioGroup.Item
      value={policy}
      id={key}
      aria-labelledby={`${key}-name`}
      aria-describedby={`${key}-about`}
      className="group/policy relative flex w-full min-w-0 flex-col gap-2 rounded-xl border bg-background p-3.5 pr-10 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:ring-1 data-[state=checked]:ring-primary dark:data-[state=checked]:bg-primary/15"
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={`${key}-name`} className="text-sm leading-snug font-medium">
          {t(`strategies.policy.${policy}.name`)}
        </span>
        {isRecommendedPolicy(policy) && <Badge variant="info">{t("strategies.stockPolicy.recommended")}</Badge>}
        {SAFEST_POLICIES.has(policy) && <Badge variant="neutral">{t("strategies.stockPolicy.safest")}</Badge>}
      </span>
      <span id={`${key}-about`} className="flex flex-col gap-1.5 text-sm leading-snug text-muted-foreground">
        <span>{t(`strategies.policy.${policy}.when`)}</span>
        <span className="hidden flex-col gap-1.5 group-data-[state=checked]/policy:flex">
          <span>
            <span className="font-medium text-foreground">{t("strategies.stockPolicy.protects")}: </span>
            {t(`strategies.policy.${policy}.price`)}
          </span>
          <span>
            <span className="font-medium text-foreground">{t("strategies.stockPolicy.tradeoff")}: </span>
            {t(`strategies.policy.${policy}.tradeoff`)}
          </span>
        </span>
      </span>
      {pending ? (
        <Skeleton className="h-4 w-56 max-w-full" />
      ) : (
        next && (
          <span className={cn("flex items-start gap-1.5 text-xs leading-snug", next.now ? "font-medium text-foreground" : "text-muted-foreground")}>
            <ClockIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            <span>{nextBuyText(next, now)}</span>
          </span>
        )
      )}
      <RadioGroup.Indicator className="absolute top-3.5 right-3.5 flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
        <CheckIcon className="size-3" aria-hidden="true" />
      </RadioGroup.Indicator>
    </RadioGroup.Item>
  );
}

/** The percent in a field as a number; null for blank or text that is not one. */
function percentOf(text: string): number | null {
  if (text.trim() === "") return null;
  const n = Number(normalizeDecimal(text));
  return Number.isFinite(n) ? n : null;
}

interface Props {
  draft: StrategyDraft;
  errors: DraftErrors;
  stocks: StockContext;
  /** Why the saved strategy's stocks wait right now; a new strategy has none. */
  waits: readonly StockWait[];
  onChange: (patch: Partial<StrategyDraft>) => void;
}

/**
 * When and at what price this strategy's tokenized stocks are bought, as a decision of its own: the policies as cards with the
 * time of the next possible buy under each, then the premium limit with an example, and the optional guard against the last close.
 */
export function StepStocks({ draft, errors, stocks, waits, onChange }: Props) {
  const t = useT();
  const clock = useMarketClock();
  const minute = Math.floor(clock.now.getTime() / 60_000);
  const { coverage } = clock;
  // The calendar search behind "next buy" is worth doing once a minute, not on every tick.
  const nexts = useMemo(
    () => (coverage ? new Map(POLICY_ORDER.map((p) => [p, nextBuyOf(p, new Date(minute * 60_000), coverage)] as const)) : null),
    [minute, coverage],
  );
  const live = livePremium(waits);

  return (
    <Decision id={sectionId("stocks")} title={t("strategies.stockPolicy.title")}>
      {stocks.mixed && <p className="text-sm text-muted-foreground">{t("strategies.costs.mixed")}</p>}
      <RadioGroup.Root
        value={draft.pricingPolicy}
        onValueChange={(pricingPolicy) => onChange({ pricingPolicy: pricingPolicy as PricingPolicy })}
        aria-label={t("strategies.stockPolicy.title")}
        className="flex flex-col gap-2"
      >
        {POLICY_ORDER.map((policy) => (
          <PolicyCard key={policy} policy={policy} next={nexts?.get(policy) ?? null} pending={clock.pending} now={clock.now} />
        ))}
      </RadioGroup.Root>
      {draft.pricingPolicy === "EXTENDED_HOURS" && <p className="text-xs text-muted-foreground">{t("strategies.policy.extendedNote")}</p>}
      <div className="flex flex-col gap-5 border-t pt-5">
        <PercentField
          id="s-stock-premium"
          label={t("strategies.costs.premium")}
          help={
            <>
              {t("strategies.help.stockPremium")}
              <span className="mt-1 block text-foreground">{premiumExample(live, percentOf(draft.stockPremium))}</span>
            </>
          }
          placeholder={t("strategies.fields.noLimit")}
          value={draft.stockPremium}
          error={errors.stockPremium}
          onChange={(stockPremium) => onChange({ stockPremium })}
        />
        {draft.pricingPolicy === "ANY_TIME_DEX" && (
          <PercentField
            id="s-stock-last-close"
            label={t("strategies.stockPolicy.lastClose")}
            help={t("strategies.stockPolicy.lastCloseHelp")}
            placeholder={t("strategies.stockPolicy.off")}
            value={draft.stockLastClosePremium}
            error={errors.stockLastClosePremium}
            onChange={(stockLastClosePremium) => onChange({ stockLastClosePremium })}
          />
        )}
        {draft.pricingPolicy === "TWENTY_FOUR_SEVEN_VERIFIED" && draft.legacyLastClose && (
          <SettingRow id="s-stock-closed" label={t("strategies.costs.closedMarket")} help={t("strategies.help.closedMarket")}>
            <Select
              value={draft.stockClosedMarket}
              onValueChange={(stockClosedMarket) => onChange({ stockClosedMarket: stockClosedMarket as StrategyDraft["stockClosedMarket"] })}
            >
              <SelectTrigger id="s-stock-closed" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="wait">{t("strategies.costs.closedWait")}</SelectItem>
                  <SelectItem value="last_close">{t("strategies.costs.closedLastClose")}</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </SettingRow>
        )}
      </div>
    </Decision>
  );
}
