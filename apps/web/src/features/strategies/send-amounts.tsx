import { useId, useState } from "react";
import { laneShares, type Basket, type ChainKey } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { lanePreviewRequest, moveEstimate } from "@/features/baskets/by-chain";
import { chainShortName } from "@/features/wallets/chain-names";
import { useLanePreviewOf } from "@/hooks/use-crosschain";
import { formatFeeUsd, formatPct, formatUsd, formatUsdWhole, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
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
      <SegmentedControl aria-label={t("strategies.send.amount")} value={size} onValueChange={setSize}>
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

/** How many chains get a row of their own: a basket spans three at most today. */
const ROWS = 3;

/**
 * What to send where at the usual size, one row per chain, for a basket on several chains; nothing for one chain. Spans, so it
 * can sit inside a paragraph.
 */
export function SendRows({ basket, minDepositUsd }: { basket: Basket | undefined; minDepositUsd: number | null }) {
  const t = useT();
  const shares = basket ? laneShares(basket) : [];
  if (shares.length < 2) return null;
  return (
    <span className="flex min-w-0 flex-col gap-1 text-sm tabular-nums">
      <span className="text-muted-foreground">{t("strategies.send.off", { usd: formatUsdWhole(SEND_SIZE) })}</span>
      {sendPlan(shares, SEND_SIZE, minDepositUsd)
        .slice(0, ROWS)
        .map((p) => (
          <span key={p.chain} className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <ChainIcon chain={p.chain} size={16} />
              <span className="min-w-0 flex-1 truncate text-foreground">{chainShortName(p.chain)}</span>
              <span className="font-medium text-foreground">{formatUsd(p.usd)}</span>
            </span>
            {p.every > 1 && (
              <span className="ps-6 text-xs text-muted-foreground">{t.plural("strategies.send.every", p.every, { min: formatUsd(minDepositUsd) })}</span>
            )}
          </span>
        ))}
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

/** What moving means for this basket at the usual size (sent to `landed`, else to its largest chain), in the engine's own figures; no figure while they are unknown. */
function useMoveText(basket: Basket, landed?: ChainKey): string {
  const t = useT();
  const shares = laneShares(basket);
  const invested = shares.reduce((sum, s) => sum + s.bps, 0);
  const home = landed ?? shares.reduce((best, s) => (s.bps > best.bps ? s : best), shares[0]!).chain;
  const request = lanePreviewRequest(
    shares.map((s) => ({ ...s, rows: [] })),
    10_000 - invested,
    home,
    SEND_SIZE,
  );
  const preview = useLanePreviewOf(request);
  const others = shares.filter((s) => s.chain !== home);
  const chain = others[0]?.chain ?? home;
  const move = others.length === 1 && preview.data ? moveEstimate(preview.data, chain) : null;
  const usd = formatUsdWhole(SEND_SIZE);
  // Sent to a chain that only takes deposits, all of it goes on: said as one sum, not as a share.
  const kind = landed ? "onward" : "move";
  if (!move) return t(`strategies.send.${kind}Unknown`, { usd });
  if (move.kind === "never") return t(`strategies.send.${kind}Never`, { usd, chain: chainShortName(chain) });
  const vars = { usd, share: formatUsd(move.shareUsd), chain: chainShortName(chain), fee: formatFeeUsd(move.feeUsd) };
  return move.deposits > 1 ? t.plural(`strategies.send.${kind}Waits`, move.deposits, vars) : t(`strategies.send.${kind}AtOnce`, vars);
}

export function MoveText({ basket, landed }: { basket: Basket; landed?: ChainKey }) {
  return useMoveText(basket, landed);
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
