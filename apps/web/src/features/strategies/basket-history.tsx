import { useState } from "react";
import { CircleDollarSignIcon } from "lucide-react";
import { CASH, diffBasket, type BasketChange, type Strategy } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { AssetSymbol } from "@/components/common/token-amount";
import { useBasketChanges } from "@/hooks/use-baskets";
import { formatDateTime, formatPct, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Heading } from "./strategy-ui";

const SHOWN = 3;
const pct = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : 1 });

function Token({ chain, token }: { chain: Strategy["chain"]; token: string }) {
  const t = useT();
  if (token !== CASH) return <AssetSymbol chain={chain} asset={token} />;
  return (
    <span className="inline-flex items-center gap-1.5 font-medium">
      <CircleDollarSignIcon className="size-4 text-muted-foreground" aria-hidden="true" />
      {t("baskets.bar.stablecoins")}
    </span>
  );
}

function Line({ mark, tone, label, children }: { mark: string; tone: string; label: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 text-sm">
      <span aria-hidden="true" className={cn("w-3 text-center font-medium", tone)}>
        {mark}
      </span>
      <span className="sr-only">{label}</span>
      {children}
    </li>
  );
}

/** One saved edit: what left, what came in, which weights moved. */
function Entry({ change, strategy }: { change: BasketChange; strategy: Strategy }) {
  const t = useT();
  const diff = diffBasket(strategy.chain, change.before, change.after);
  const rotation = strategy.allocation.mode === "rotation";
  return (
    <li className="relative flex flex-col gap-1.5">
      <span aria-hidden="true" className="absolute top-1.5 -left-[1.28rem] size-2 rounded-full bg-border ring-4 ring-card" />
      <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <time dateTime={change.at} title={formatDateTime(change.at)}>
          {timeAgo(change.at)}
        </time>
        {rotation && <span className="truncate">{change.basketName}</span>}
      </p>
      <ul className="flex flex-col gap-1">
        {diff.removed.map((i) => (
          <Line key={`-${i.token}`} mark="−" tone="text-danger" label={t("strategies.basketHistory.removed")}>
            <Token chain={strategy.chain} token={i.token} />
            <span className="text-muted-foreground tabular-nums">{t("strategies.basketHistory.was", { weight: pct(i.weightBps) })}</span>
          </Line>
        ))}
        {diff.added.map((i) => (
          <Line key={`+${i.token}`} mark="+" tone="text-success" label={t("strategies.basketHistory.added")}>
            <Token chain={strategy.chain} token={i.token} />
            <span className="text-muted-foreground tabular-nums">{pct(i.weightBps)}</span>
          </Line>
        ))}
        {diff.reweighted.map((i) => (
          <Line key={`~${i.token}`} mark="↔" tone="text-muted-foreground" label={t("strategies.basketHistory.reweighted")}>
            <Token chain={strategy.chain} token={i.token} />
            <span className="text-muted-foreground tabular-nums">
              {pct(i.fromBps)} → {pct(i.toBps)}
            </span>
          </Line>
        ))}
      </ul>
    </li>
  );
}

/**
 * The edits made to the baskets this strategy buys, newest first. It explains why the results hold tokens the basket no
 * longer lists. Shows nothing until a basket has been edited.
 */
export function BasketHistory({ strategy }: { strategy: Strategy }) {
  const t = useT();
  const changes = useBasketChanges(strategy.id);
  const [all, setAll] = useState(false);
  if (changes.isError) return <p className="text-sm text-muted-foreground">{t("strategies.basketHistory.failed")}</p>;
  const list = changes.data ?? [];
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, SHOWN);
  return (
    <section aria-label={t("strategies.basketHistory.title")} className="flex min-w-0 flex-col gap-3 border-t pt-4">
      <div className="flex flex-col gap-1">
        <Heading>{t("strategies.basketHistory.title")}</Heading>
        <p className="text-xs text-muted-foreground">{t("strategies.basketHistory.note")}</p>
      </div>
      <ol className="ml-1 flex flex-col gap-4 border-l pl-4">
        {shown.map((c) => (
          <Entry key={c.id} change={c} strategy={strategy} />
        ))}
      </ol>
      {list.length > SHOWN && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 self-start text-muted-foreground"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
        >
          {all ? t("strategies.basketHistory.showLess") : t("strategies.basketHistory.showAll", { count: list.length })}
        </Button>
      )}
    </section>
  );
}
