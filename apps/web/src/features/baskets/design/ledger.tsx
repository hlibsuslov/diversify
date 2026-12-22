// Prototype A: one row per basket, columns that line up so baskets compare; a row opens to every asset.
import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { Basket } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useBasketFacts } from "./facts";
import { type Actions, BasketActions, Chains, Mix, pct, Problem, AssetName, usersText } from "./parts";

const COLUMNS = "xl:grid-cols-[minmax(13rem,1fr)_minmax(16rem,2fr)_minmax(9rem,0.9fr)_minmax(10rem,1fr)_4.5rem]";
const TOP = 4;

function Row({ basket, ...actions }: Actions & { basket: Basket }) {
  const f = useBasketFacts(basket);
  const [open, setOpen] = useState(false);
  const rest = f.assets.length - TOP;
  return (
    <li className="px-4 py-4">
      <div className={cn("grid items-center gap-x-6 gap-y-2", COLUMNS)}>
        <div className="flex min-w-0 items-start gap-1">
          <Button variant="ghost" size="icon-sm" className="-ml-2" aria-expanded={open} aria-label={`Assets of ${basket.name}`} onClick={() => setOpen(!open)}>
            {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
          <div className="min-w-0">
            <h2 className="truncate font-semibold">{basket.name}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {f.assets.length} assets{f.kind && ` · ${f.kind}`}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <Mix assets={f.assets} />
          <p className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs">
            {f.assets.slice(0, TOP).map((a) => (
              <span key={a.address} className="inline-flex items-center gap-1.5">
                <AssetName a={a} />
                <span className="text-muted-foreground tabular-nums">{pct(a.bps)}</span>
              </span>
            ))}
            {rest > 0 && <span className="text-muted-foreground">+{rest} more</span>}
          </p>
        </div>
        <div className="flex flex-col gap-1 text-sm">
          <Chains facts={f} />
        </div>
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <span className={cn("truncate", f.users.length === 0 && "text-muted-foreground")}>{usersText(f)}</span>
          <Problem facts={f} className="text-xs" />
        </div>
        <div className="justify-self-end">
          <BasketActions basket={basket} {...actions} />
        </div>
      </div>
      {open && (
        <ul className="mt-3 grid gap-x-8 gap-y-1.5 pl-7 text-sm sm:grid-cols-2 xl:grid-cols-4">
          {f.assets.map((a) => (
            <li
              key={a.address}
              className={cn(
                "flex items-center justify-between gap-3",
                a.issue === "costly" && "text-warning",
                a.issue && a.issue !== "costly" && "text-destructive",
              )}
            >
              <AssetName a={a} />
              <span className="tabular-nums">{pct(a.bps)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function Ledger({ baskets, ...actions }: Actions & { baskets: Basket[] }) {
  return (
    <div className="rounded-xl border bg-card">
      <div aria-hidden="true" className={cn("hidden gap-x-6 border-b px-4 py-2 text-xs text-muted-foreground xl:grid", COLUMNS)}>
        <span className="pl-6">Basket</span>
        <span>Contents</span>
        <span>Chains</span>
        <span>Used by</span>
      </div>
      <ul className="divide-y">
        {baskets.map((b) => (
          <Row key={b.id} basket={b} {...actions} />
        ))}
      </ul>
    </div>
  );
}
