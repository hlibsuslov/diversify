import { useId, useState } from "react";
import { laneShares, type Basket, type ChainKey } from "@diversify/shared";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { lanePreviewRequest, moveEstimate } from "@/features/baskets/by-chain";
import { chainShortName } from "@/features/wallets/chain-names";
import { useLanePreviewOf } from "@/hooks/use-crosschain";
import { formatFeeUsd, formatPct, formatUsd, formatUsdWhole, normalizeDecimal } from "@/lib/format";
import { INTL_TAG, useLocale, useT } from "@/lib/i18n";
import { sendPlan } from "./lane-model";
import type { StrategyDraft } from "./strategy-draft";

/** The owner's deposit sizes; the middle one is where every sum starts. */
const SIZES = [3, 5, 10] as const;
export const SEND_SIZE: number = SIZES[1];

/** The sizes of a deposit as a row of choices, the last one typed. `usd` is 0 while the typed amount is no number. */
export function useSendAmount() {
  const t = useT();
  const id = useId();
  const [size, setSize] = useState(String(SEND_SIZE));
  const [typed, setTyped] = useState("");
  const other = size === "other";
  const usd = other ? Number(normalizeDecimal(typed)) || 0 : Number(size);
  const picker = (
    <div className="flex flex-wrap items-center gap-2">
      <SegmentedControl role="radiogroup" aria-label={t("strategies.send.amount")} value={size} onValueChange={setSize}>
        {SIZES.map((s) => (
          <SegmentedControlItem key={s} value={String(s)}>
            {formatUsdWhole(s)}
          </SegmentedControlItem>
        ))}
        <SegmentedControlItem value="other">{t("strategies.send.other")}</SegmentedControlItem>
      </SegmentedControl>
      {other && (
        <Input
          id={id}
          className="w-28 tabular-nums"
          inputMode="decimal"
          aria-label={t("strategies.send.otherLabel")}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      )}
    </div>
  );
  return { usd, picker };
}

/** "of $5, $3.50 to Solana and $1.50 to BNB Chain" for a basket on several chains; nothing for one chain. */
export function SendLine({ basket, minDepositUsd }: { basket: Basket | undefined; minDepositUsd: number | null }) {
  const t = useT();
  const { locale } = useLocale();
  const shares = basket ? laneShares(basket) : [];
  if (shares.length < 2) return null;
  const plan = sendPlan(shares, SEND_SIZE, minDepositUsd);
  const to = (chain: ChainKey, usd: number) => t("strategies.send.to", { chain: chainShortName(chain), usd: formatUsd(usd) });
  const list = new Intl.ListFormat(INTL_TAG[locale], { type: "conjunction" }).format(plan.map((p) => to(p.chain, p.usd)));
  return (
    <span className="block text-sm text-muted-foreground tabular-nums">
      {t("strategies.send.off", { usd: formatUsdWhole(SEND_SIZE), list })}
      {plan.some((p) => p.tooSmall) && <span className="block">{t("strategies.send.tooSmall", { min: formatUsd(minDepositUsd) })}</span>}
    </span>
  );
}

/** Under 100% the strategy takes less than what is sent. */
export function SendShare({ percentBps }: { percentBps: number }) {
  const t = useT();
  if (percentBps >= 10_000) return null;
  return <p className="text-sm text-muted-foreground">{t("strategies.send.share", { pct: formatPct(percentBps / 100, { digits: 0 }) })}</p>;
}

/** The basket a draft buys first: its own, or the first of a rotation. */
export const draftBasket = (baskets: readonly Basket[], draft: StrategyDraft): Basket | undefined =>
  baskets.find((b) => b.id === (draft.allocMode === "basket" ? draft.basketId : draft.rotationBasketIds[0]));

export function spansChains(baskets: readonly Basket[], draft: StrategyDraft): boolean {
  const basket = draftBasket(baskets, draft);
  return basket !== undefined && laneShares(basket).length > 1;
}

/** What moving means for this basket at the usual size, in the engine's own figures; no figure while they are unknown. */
function useMoveText(basket: Basket): string {
  const t = useT();
  const shares = laneShares(basket);
  const invested = shares.reduce((sum, s) => sum + s.bps, 0);
  const home = shares.reduce((best, s) => (s.bps > best.bps ? s : best), shares[0]!).chain;
  const request = lanePreviewRequest(
    shares.map((s) => ({ ...s, rows: [] })),
    10_000 - invested,
    home,
    SEND_SIZE,
  );
  const preview = useLanePreviewOf(request);
  const others = shares.filter((s) => s.chain !== home);
  const chain = others[0]!.chain;
  const move = others.length === 1 && preview.data ? moveEstimate(preview.data, chain) : null;
  const usd = formatUsdWhole(SEND_SIZE);
  if (!move) return t("strategies.send.moveUnknown", { usd });
  if (move.kind === "never") return t("strategies.send.moveNever", { usd, chain: chainShortName(chain) });
  const vars = { usd, share: formatUsd(move.shareUsd), chain: chainShortName(chain), fee: formatFeeUsd(move.feeUsd) };
  return move.deposits > 1 ? t.plural("strategies.send.moveWaits", move.deposits, vars) : t("strategies.send.moveAtOnce", vars);
}

export function MoveText({ basket }: { basket: Basket }) {
  return useMoveText(basket);
}

/** The whole choice of who carries money between chains, for a strategy being created. */
export function MoveForMe({ basket, checked, onChange }: { basket: Basket; checked: boolean; onChange: (checked: boolean) => void }) {
  const t = useT();
  const id = useId();
  const help = useMoveText(basket);
  return (
    <Field orientation="horizontal" className="items-start">
      <Checkbox id={id} className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} aria-describedby={`${id}-help`} />
      <FieldContent>
        <FieldLabel htmlFor={id}>{t("strategies.send.move")}</FieldLabel>
        <FieldDescription id={`${id}-help`} className="tabular-nums">
          {help}
        </FieldDescription>
      </FieldContent>
    </Field>
  );
}
