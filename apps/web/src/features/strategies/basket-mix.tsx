import { CircleDollarSignIcon } from "lucide-react";
import { CASH, isMultiChain, itemChain, type Basket, type ChainKey, type Strategy } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { ChainBadge } from "@/components/common/chain-badge";
import { AssetSymbol } from "@/components/common/token-amount";
import { TokenStack } from "@/components/common/token-stack";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { evenWeightBps } from "./overview-model";
import { basketName } from "./strategy-state";
import { Heading } from "./strategy-ui";

type Kind = "crypto" | "stock" | "cash";
const BAR_TONE: Record<Kind, string> = { crypto: "bg-primary", stock: "bg-chart-3", cash: "bg-muted-foreground/50" };

/** The basket the strategy buys now: its own, or the current one of a rotation. */
export function activeBasketOf(s: Strategy, baskets: Basket[]): Basket | undefined {
  const activeId = s.allocation.mode === "basket" ? s.allocation.basketId : (s.state.activeBasketId ?? s.allocation.basketIds[0] ?? null);
  return baskets.find((b) => b.id === activeId);
}

/** Where a token of the strategy's basket is bought: a basket with lanes may put it on another chain than the strategy's own. */
export function tokenChain(s: Pick<Strategy, "chain">, basket: Basket | undefined, token: string): ChainKey {
  const item = basket?.items.find((i) => i.token === token);
  return basket && item ? itemChain(item, basket) : s.chain;
}

/**
 * What one buy is split into: token icons and weights, with the crypto / stocks share when the basket mixes them. An even split reads
 * as one line ("20 assets · 5% each") under the token icons unless `summarizeEven` is off: identical bars say nothing.
 */
export function BasketMix({
  strategy: s,
  baskets,
  limit = 6,
  heading = true,
  summarizeEven = true,
}: {
  strategy: Strategy;
  baskets: Basket[];
  limit?: number;
  heading?: boolean;
  summarizeEven?: boolean;
}) {
  const t = useT();
  const basket = activeBasketOf(s, baskets);
  const items = [...(basket?.items ?? [])].sort((a, b) => b.weightBps - a.weightBps);
  const home = basket?.chain ?? s.chain;
  const chainOf = (item: (typeof items)[number]) => (basket ? itemChain(item, basket) : home);
  const bought = items.filter((i) => i.token !== CASH);
  const addresses = bought.map((i) => i.token);
  const tokens = useTokensOnChains(bought.map((i) => ({ chain: chainOf(i), address: i.token })));
  const known = new Map(tokens.map((tk) => [`${tk.chain}:${tk.address.toLowerCase()}`, tk]));
  const keyOf = (item: (typeof items)[number]) => `${chainOf(item)}:${item.token.toLowerCase()}`;
  /** A basket with a token on another chain says which chain each token is bought on. */
  const lanes = basket ? isMultiChain(basket) : false;
  // Classes are only shown once every token is known, so a slow lookup never reads as "all crypto".
  const loaded = addresses.length > 0 && tokens.length >= addresses.length;
  const kindOf = (item: (typeof items)[number]): Kind => (item.token === CASH ? "cash" : isStock(known.get(keyOf(item))) ? "stock" : "crypto");

  const share: Record<Kind, number> = { crypto: 0, stock: 0, cash: 0 };
  if (loaded || items.every((i) => i.token === CASH)) for (const i of items) share[kindOf(i)] += i.weightBps / 100;
  const kinds = (Object.keys(share) as Kind[]).filter((k) => share[k] > 0);
  const label: Record<Kind, string> = { crypto: t("strategies.cards.crypto"), stock: t("baskets.card.stocks"), cash: t("baskets.bar.stablecoins") };
  const classBadge = !loaded
    ? null
    : share.stock === 0
      ? t("strategies.cards.crypto")
      : share.crypto === 0 && share.cash === 0
        ? t("baskets.card.stocks")
        : t("baskets.card.stocksCrypto");

  const title =
    s.allocation.mode === "basket"
      ? (basketName(baskets, s.allocation.basketId) ?? t("strategies.card.deletedBasket"))
      : basket
        ? t("strategies.card.rotationNow", { count: s.allocation.basketIds.length, name: basket.name })
        : t("strategies.card.rotation", { count: s.allocation.basketIds.length });
  const top = items[0]?.weightBps ?? 1;
  const even = summarizeEven ? evenWeightBps(items.map((i) => i.weightBps)) : null;

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        {heading ? <Heading>{t("strategies.cards.buys")}</Heading> : <span />}
        {classBadge && <Badge variant={share.stock > 0 ? "info" : "neutral"}>{classBadge}</Badge>}
      </div>
      <div className="flex flex-col gap-0.5">
        <p className="truncate font-medium" title={title}>
          {title}
        </p>
        {s.allocation.mode === "rotation" && <p className="text-sm text-muted-foreground">{t(`strategies.switchesEvery.${s.allocation.period}`)}</p>}
      </div>
      {kinds.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <div
            className="flex h-2 gap-px overflow-hidden rounded-full"
            role="img"
            aria-label={kinds.map((k) => `${label[k]} ${formatPct(share[k], { digits: 0 })}`).join(", ")}
          >
            {kinds.map((k) => (
              <span key={k} className={BAR_TONE[k]} style={{ width: `${share[k]}%` }} />
            ))}
          </div>
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {kinds.map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className={cn("size-2 rounded-[2px]", BAR_TONE[k])} />
                {label[k]} <span className="tabular-nums">{formatPct(share[k], { digits: 0 })}</span>
              </span>
            ))}
          </p>
        </div>
      )}
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("home.brief.noBasket")}</p>
      ) : even !== null ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TokenStack chain={home} tokens={addresses} chains={bought.map(chainOf)} max={8} size="md" />
          <p className="text-sm text-muted-foreground tabular-nums">
            {t.plural("strategies.overview.equalSplit", items.length, { pct: formatPct(even / 100, { digits: even % 100 === 0 ? 0 : 1 }) })}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2.5">
          {items.slice(0, limit).map((item) => {
            const kind = kindOf(item);
            return (
              <li key={`${item.chain ?? ""}:${item.token}`} className="grid grid-cols-[minmax(0,1fr)_3.5rem_2.75rem] items-center gap-3 text-sm">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  {item.token === CASH ? (
                    <span className="inline-flex items-center gap-2 font-medium">
                      <CircleDollarSignIcon className="size-6 text-muted-foreground" aria-hidden="true" />
                      {t("baskets.bar.stablecoins")}
                    </span>
                  ) : (
                    <AssetSymbol chain={chainOf(item)} asset={item.token} iconSize="md" className="min-w-0 gap-2" />
                  )}
                  {lanes && item.token !== CASH && <ChainBadge chain={chainOf(item)} />}
                  {loaded && kind === "stock" && (
                    <Badge variant="info" className="shrink-0">
                      {t("status.stock")}
                    </Badge>
                  )}
                </span>
                <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <span className={cn("block h-full rounded-full", BAR_TONE[kind])} style={{ width: `${Math.max(6, (item.weightBps / top) * 100)}%` }} />
                </span>
                <span className="text-right font-medium tabular-nums">{formatPct(item.weightBps / 100, { digits: item.weightBps % 100 === 0 ? 0 : 1 })}</span>
              </li>
            );
          })}
        </ul>
      )}
      {even === null && items.length > limit && <p className="text-sm text-muted-foreground">{t("strategies.cards.more", { count: items.length - limit })}</p>}
    </div>
  );
}
