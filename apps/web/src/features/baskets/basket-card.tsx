import { PencilIcon, Trash2Icon } from "lucide-react";
import { basketChains, CASH, itemChain, type Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChainBadge } from "@/components/common/chain-badge";
import { Badge } from "@/components/ui/badge";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { useT } from "@/lib/i18n";
import { classMix } from "./stock-mix-note";
import { WeightBar } from "./weight-bar";

interface Props {
  basket: Basket;
  usedBy: number;
  onEdit: (b: Basket) => void;
  onDelete: (b: Basket) => void;
  /** An unsaved draft of this basket is kept in this browser. */
  draft?: boolean;
  /** A small line above the name, such as the basket's sector. */
  eyebrow?: string;
}

export function BasketCard({ basket, usedBy, onEdit, onDelete, draft, eyebrow }: Props) {
  const t = useT();
  const mix = classMix(useTokensOnChains(basket.items.filter((i) => i.token !== CASH).map((i) => ({ chain: itemChain(i, basket), address: i.token }))));
  const chains = basketChains(basket).length;
  return (
    <Card className="min-w-0">
      <CardHeader>
        {eyebrow && <p className="text-xs font-medium text-muted-foreground">{eyebrow}</p>}
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="truncate">{basket.name}</span>
          <ChainBadge chain={basket.chain} />
          {chains > 1 && <Badge variant="outline">{t.plural("baskets.card.chains", chains)}</Badge>}
          {mix.hasStocks && <Badge variant="info">{mix.mixed ? t("baskets.card.stocksCrypto") : t("baskets.card.stocks")}</Badge>}
          {draft && <Badge variant="outline">{t("drafts.badge")}</Badge>}
        </CardTitle>
        <CardDescription className="line-clamp-2">{basket.description || t.plural("baskets.card.tokens", basket.items.length)}</CardDescription>
        <CardAction className="flex gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label={t("baskets.card.edit", { name: basket.name })} onClick={() => onEdit(basket)}>
            <PencilIcon />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={t("baskets.card.delete", { name: basket.name })} onClick={() => onDelete(basket)}>
            <Trash2Icon />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <WeightBar
          chain={basket.chain}
          items={basket.items.map((i) => ({ token: i.token, bps: i.weightBps, ...(i.chain && { chain: i.chain }) }))}
          size="sm"
          legendLimit={5}
        />
        <p className="text-xs text-muted-foreground">{usedBy > 0 ? t.plural("baskets.card.usedBy", usedBy) : t("baskets.card.unused")}</p>
      </CardContent>
    </Card>
  );
}
