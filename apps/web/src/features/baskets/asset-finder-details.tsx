import { useEffect, useRef, useState } from "react";
import { ChevronLeftIcon } from "lucide-react";
import type { AssetCatalogRow, ChainKey, Placement, PlacementOption, PlacementRequest, StableCoin } from "@diversify/shared";
import { ChainComparison } from "@/components/common/chain-comparison";
import { costWithPct, noneText, optionWho } from "@/components/common/chain-comparison-model";
import { ChainIcon } from "@/components/common/chain-icon";
import { ErrorState, RetryLine } from "@/components/common/states";
import { TokenIcon } from "@/components/common/token-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { usePlacement } from "@/hooks/use-tokens";
import { chainName, MAINNET_KEYS } from "@/lib/chains";
import { useLocale, useT } from "@/lib/i18n";
import { rowOption } from "./asset-catalog-model";
import { assetName, assetNotes } from "./asset-finder-row";

/** What the finder does with an option when it is opened from a basket: put it in. */
export interface FinderAdd {
  onAdd: (option: PlacementOption) => void;
  /** The basket already lists this token on this chain. */
  has: (option: PlacementOption) => boolean;
  /** The basket can take no more tokens. */
  full: boolean;
}

const ANYWHERE = "any";
const DEPOSITS: { chain: ChainKey; coin: StableCoin }[] = MAINNET_KEYS.flatMap((chain) => (["USDT", "USDC"] as const).map((coin) => ({ chain, coin })));

/** One asset, over the list: which issuer's token on which chain the engine would buy for the amount, and why (docs/ASSET_PLACEMENT.md). */
export function FinderDetails({ asset, buyUsd, onBack, add }: { asset: AssetCatalogRow; buyUsd: number; onBack: () => void; add?: FinderAdd }) {
  const t = useT();
  const { locale } = useLocale();
  const [deposit, setDeposit] = useState(ANYWHERE);
  const back = useRef<HTMLButtonElement>(null);
  const lands = DEPOSITS.find((d) => `${d.chain}:${d.coin}` === deposit);
  const req: PlacementRequest = {
    ...("query" in asset.open ? { query: asset.open.query, kind: asset.kind } : asset.open),
    buyUsd,
    ...(lands && { deposit: lands }),
  };
  const placement = usePlacement(req);
  const option = rowOption(asset);
  const notes = assetNotes(asset, t);

  useEffect(() => back.current?.focus({ preventScroll: true }), []);

  return (
    <section aria-label={asset.ticker} className="absolute inset-0 z-20 overflow-x-hidden overflow-y-auto overscroll-contain bg-popover">
      <div className="flex max-w-4xl flex-col gap-4 px-4 pb-6 sm:px-6">
        <div className="sticky top-0 z-10 -mx-2.5 bg-popover pt-3">
          <Button ref={back} variant="ghost" size="sm" onClick={onBack}>
            <ChevronLeftIcon data-icon="inline-start" />
            {t("baskets.finder.back")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-1 basis-60 items-center gap-3">
            {option && <TokenIcon chain={option.chain} asset={option.address} symbol={asset.ticker} size="xl" />}
            <div className="min-w-0">
              <h3 className="flex flex-wrap items-center gap-x-2 text-base">
                <span className="font-semibold">{asset.ticker}</span>
                <span className="min-w-0 wrap-anywhere">{assetName(asset, locale, t)}</span>
                {asset.leverage !== 1 && <Badge variant="outline">{asset.leverage}x</Badge>}
              </h3>
              {notes.length > 0 && <p className="text-sm text-muted-foreground">{notes.join(" · ")}</p>}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Label htmlFor="finder-deposit" className="font-normal text-muted-foreground">
              {t("baskets.finder.deposit")}
            </Label>
            <Select value={deposit} onValueChange={setDeposit}>
              <SelectTrigger id="finder-deposit" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={ANYWHERE}>{t("baskets.finder.anywhere")}</SelectItem>
                  {DEPOSITS.map((d) => (
                    <SelectItem key={`${d.chain}:${d.coin}`} value={`${d.chain}:${d.coin}`}>
                      <span className="flex items-center gap-2">
                        <ChainIcon chain={d.chain} size={14} />
                        {d.coin} · {chainName(d.chain)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
        {placement.isPending && <Skeleton className="h-40 w-full" role="status" aria-label={t("common.loading")} />}
        {placement.isError &&
          (placement.data ? (
            <RetryLine text={t("baskets.finder.old")} onRetry={() => void placement.refetch()} />
          ) : (
            <ErrorState title={t("baskets.finder.failed")} error={placement.error} onRetry={() => void placement.refetch()} />
          ))}
        {placement.data && <PlacementResult placement={placement.data} moving={lands !== undefined} {...(add && { add })} />}
      </div>
    </section>
  );
}

function PlacementResult({ placement, moving, add }: { placement: Placement; moving: boolean; add?: FinderAdd }) {
  const t = useT();
  const recommended = placement.options.find((o) => o.recommended);
  return (
    <div className="flex flex-col gap-3" data-testid="placement-result">
      <p className="text-sm">
        {recommended
          ? t("baskets.finder.why", {
              what: `${optionWho(recommended)} · ${chainName(recommended.chain)}`,
              cost: costWithPct(recommended.costPct.total ?? 0, placement.buyUsd),
            })
          : noneText(placement, t)}
      </p>
      <ChainComparison placement={placement} moving={moving} {...(add && { action: (o: PlacementOption) => <AddOption option={o} add={add} /> })} />
    </div>
  );
}

/**
 * Puts an option in the basket. The rules decide what may be bought, so an option that fails one can't be added; one that can't be
 * told yet can (it is measured, never recommended on a guess). Only the recommended one is the primary action.
 */
function AddOption({ option: o, add }: { option: PlacementOption; add: FinderAdd }) {
  const t = useT();
  const added = add.has(o);
  const name = `${optionWho(o)} · ${chainName(o.chain)}`;
  return (
    <Button
      type="button"
      size="sm"
      variant={o.recommended ? "default" : "outline"}
      disabled={added || add.full || o.eligible === false}
      aria-label={t("baskets.finder.addLabel", { name })}
      onClick={() => add.onAdd(o)}
    >
      {added ? t("baskets.finder.inBasket") : t("common.add")}
    </Button>
  );
}
