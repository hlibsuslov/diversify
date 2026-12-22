// Prototype B: a column per basket, its assets ranked with their shares.
import { useState } from "react";
import type { Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { useBasketFacts } from "./facts";
import { type Actions, BasketActions, Chains, pct, Problem, AssetName, usersText } from "./parts";

const TOP = 6;

function Column({ basket, ...actions }: Actions & { basket: Basket }) {
  const f = useBasketFacts(basket);
  const [all, setAll] = useState(false);
  const most = f.assets[0]?.bps ?? 1;
  const shown = all ? f.assets : f.assets.slice(0, TOP);
  return (
    <Card className="min-w-0 gap-4 p-5">
      <header className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{basket.name}</h2>
          <p className="truncate text-xs text-muted-foreground">
            {f.assets.length} assets{f.kind && ` · ${f.kind}`}
          </p>
        </div>
        <BasketActions basket={basket} {...actions} />
      </header>
      <p className="text-sm">
        <Chains facts={f} />
      </p>
      <ul className="flex flex-col gap-2 text-sm">
        {shown.map((a) => (
          <li key={a.address} className="grid grid-cols-[7rem_1fr_3rem] items-center gap-3">
            <span className={cn(a.issue === "costly" && "text-warning", a.issue && a.issue !== "costly" && "text-destructive")}>
              <AssetName a={a} />
            </span>
            <span aria-hidden="true" className="h-1.5 rounded-full bg-primary/60" style={{ width: `${(a.bps / most) * 100}%` }} />
            <span className="text-right text-muted-foreground tabular-nums">{pct(a.bps)}</span>
          </li>
        ))}
      </ul>
      {f.assets.length > TOP && (
        <Button variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `${f.assets.length - TOP} more`}
        </Button>
      )}
      <footer className="mt-auto flex flex-col gap-1 border-t pt-3 text-sm">
        <span className={cn("truncate", f.users.length === 0 && "text-muted-foreground")}>{usersText(f)}</span>
        <Problem facts={f} />
      </footer>
    </Card>
  );
}

export function Columns({ baskets, ...actions }: Actions & { baskets: Basket[] }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
      {baskets.map((b) => (
        <Column key={b.id} basket={b} {...actions} />
      ))}
    </div>
  );
}
