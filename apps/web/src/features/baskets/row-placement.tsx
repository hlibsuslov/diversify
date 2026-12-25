import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { ChainKey, Placement, PlacementOption, PlacementRequest } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainBadge } from "@/components/common/chain-badge";
import { ChainComparison } from "@/components/common/chain-comparison";
import { compareRequest, costWithPct, optionWho, sameToken, stateText } from "@/components/common/chain-comparison-model";
import { RetryLine } from "@/components/common/states";
import { useDebounced } from "@/hooks/use-debounced";
import { useOnScreen } from "@/hooks/use-on-screen";
import { usePlacement } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT, type Translate } from "@/lib/i18n";
import { SameCompany } from "./same-company";
import { cn } from "@/lib/utils";

type Line = { tone: "muted" | "warning"; text: string };
/** A row's place on screen, watched once for everything the row asks. */
interface Seen {
  anchor: (element: HTMLElement | null) => void;
  onScreen: boolean;
}

/** Why the engine wouldn't choose this token now, for one it doesn't recommend: the rule it fails, or what isn't known yet. */
export function notRecommendedText(o: PlacementOption, t: Translate): string {
  const why = o.state === "unmeasured" && o.why && o.why.code !== "not_measured" && o.why.code !== "outdated" ? o.why.code : null;
  const reason =
    why === "market_closed"
      ? t(o.costPct.total === null ? "baskets.finder.marketClosed" : "compare.measuredClosed")
      : why
        ? t(`compare.why.${why}`, { usd: "—", pct: "—" })
        : t("baskets.finder.notMeasured");
  return t("baskets.lanes.notRecommended", { why: reason });
}

/**
 * Why this chain, in one line: the best chain for this token (and what a buy costs there), the rule it fails, or a chain where the
 * same buy costs less. One the rules can't judge yet says it isn't recommended, and why.
 */
export function placementLine(placement: Placement | undefined, chain: ChainKey, token: string, t: Translate): Line | null {
  if (!placement) return null;
  const mine = placement.options.find((o) => o.chain === chain && o.address.toLowerCase() === token.toLowerCase());
  if (!mine) return null;
  if (mine.recommended && mine.costPct.total !== null)
    return { tone: "muted", text: t("baskets.lanes.best", { cost: costWithPct(mine.costPct.total, placement.buyUsd) }) };
  const best = placement.options.find((o) => o.recommended);
  if (mine.state === "fails") {
    const failed = stateText(mine, best, t, placement.buyUsd);
    return failed ? { tone: "warning", text: failed } : null;
  }
  if (mine.eligible === null) return { tone: "muted", text: notRecommendedText(mine, t) };
  // Cheaper only when both costs are known and differ in the two digits shown.
  if (mine.eligible !== true || !best || mine.costPct.total === null || best.costPct.total === null) return null;
  if (mine.costPct.total - best.costPct.total < 0.005) return null;
  const where = { chain: chainShortName(best.chain), cost: costWithPct(best.costPct.total, placement.buyUsd) };
  // Another issuer's token is another instrument: named, and no fault of this chain.
  return best.issuer === mine.issuer
    ? { tone: "warning", text: t("baskets.lanes.cheaper", where) }
    : { tone: "muted", text: t("baskets.lanes.cheaperIssuer", { ...where, issuer: optionWho(best) }) };
}

interface PlacedToken {
  chain: ChainKey;
  token: string;
  buyUsd: number;
  /** Where the basket's money lands: the cost then counts moving it. */
  deposit?: PlacementRequest["deposit"];
  /** Puts another option in this one's place. Without it the comparison only reads. */
  onUse?: (option: PlacementOption) => void;
}

/**
 * A basket row's chain. When the basket spans chains (`named`): a chip with its name and the engine's reason. Either way the
 * comparison of every chain and issuer is one click away. With `home`, a token off the basket's chain also says what the same company
 * costs there. `compared: false` leaves only that. A row out of sight asks nothing: 60 rows would be 90 requests at once.
 */
export function RowPlacement({ named, home, compared, ...placed }: PlacedToken & { named: boolean; home?: ChainKey; compared?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const seen = useOnScreen(anchor);
  const offHome = home !== undefined && placed.chain !== home && placed.token.length >= 20;
  return (
    <>
      {compared !== false && named && <ChainBadge chain={placed.chain} />}
      {compared !== false && <PlacementReason {...placed} markOnly={!named} seen={{ anchor: setAnchor, onScreen: seen }} />}
      {offHome && (
        <SameCompany
          token={{ chain: placed.chain, address: placed.token }}
          home={home}
          buyUsd={placed.buyUsd}
          ask={compared === false || seen}
          {...(placed.onUse && { onUse: placed.onUse })}
        />
      )}
    </>
  );
}

/** The placement of a row's asset. A slider dragged over many weights asks once it holds still, and a row out of sight doesn't ask. */
function useRowPlacement({ chain, token, buyUsd, deposit }: PlacedToken, ask = true) {
  const buy = useDebounced(buyUsd, 400);
  return usePlacement(ask && token.length >= 20 ? compareRequest({ chain, address: token }, buy, deposit) : null);
}

/** The engine's reason for a token's chain, in one line that opens the comparison. `markOnly`: said only for one it doesn't recommend. */
export function PlacementReason({ markOnly = false, seen, ...placed }: PlacedToken & { markOnly?: boolean; seen?: Seen }) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const own = useOnScreen(seen ? null : anchor);
  const placement = useRowPlacement(placed, seen ? seen.onScreen : own);
  if (placed.token.length < 20) return null;
  const mine = placement.data?.options.find((o) => sameToken(o, { chain: placed.chain, address: placed.token }));
  const line = markOnly && mine?.eligible === true ? null : placementLine(placement.data, placed.chain, placed.token, t);
  return <CompareChains {...placed} line={line} anchor={seen?.anchor ?? setAnchor} />;
}

function CompareChains({ line, anchor, ...placed }: PlacedToken & { line: Line | null; anchor: (element: HTMLElement | null) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={anchor}
          type="button"
          variant="ghost"
          size="xs"
          className={cn(
            "h-auto min-h-6 max-w-full gap-1 px-1 text-left text-xs font-normal whitespace-normal",
            line?.tone === "warning" ? "text-warning hover:text-warning" : "text-muted-foreground",
          )}
        >
          {line?.text ?? t("compare.open")}
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-label={t("compare.open")}
        className="max-h-(--radix-popover-content-available-height) w-[37rem] max-w-[calc(100vw-1rem)] overflow-y-auto p-3"
      >
        <Comparison {...placed} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Mounted with the popover: nothing is asked before it opens. */
function Comparison({ onUse, onDone, ...placed }: PlacedToken & { onDone: () => void }) {
  const t = useT();
  const placement = useRowPlacement(placed);
  const current = { chain: placed.chain, address: placed.token };
  if (placement.isError && !placement.data)
    return (
      <RetryLine text={placement.error instanceof Error ? placement.error.message : t("baskets.finder.failed")} onRetry={() => void placement.refetch()} />
    );
  if (!placement.data) return <Skeleton className="h-20 w-full" />;
  return (
    <ChainComparison
      placement={placement.data}
      current={current}
      moving={placed.deposit !== undefined}
      {...(onUse && {
        action: (o: PlacementOption) =>
          !sameToken(o, current) &&
          o.eligible !== false && (
            <Button
              type="button"
              size="xs"
              variant={o.recommended ? "default" : "outline"}
              aria-label={t("compare.useLabel", { name: `${optionWho(o)} · ${chainShortName(o.chain)}` })}
              onClick={() => {
                onUse(o);
                onDone();
              }}
            >
              {t("compare.use")}
            </Button>
          ),
      })}
    />
  );
}
