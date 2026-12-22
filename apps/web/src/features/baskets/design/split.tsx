// Prototype C: the list to pick from on the left, one basket in full on the right.
import { useState } from "react";
import { Link } from "react-router";
import type { Basket } from "@diversify/shared";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPct, formatUsd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useBasketFacts } from "./facts";
import { type Actions, BasketActions, Chains, chainLabel, issueText, Mix, pct, Problem, AssetName } from "./parts";

function Item({ basket, selected, onSelect }: { basket: Basket; selected: boolean; onSelect: () => void }) {
  const f = useBasketFacts(basket);
  return (
    <li>
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className={cn(
          "flex w-full flex-col gap-2 rounded-lg px-3 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
          selected ? "bg-muted" : "hover:bg-muted/50",
        )}
      >
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate font-medium">{basket.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{f.assets.length} assets</span>
        </span>
        <Mix assets={f.assets} />
        <Problem facts={f} className="text-xs" />
      </button>
    </li>
  );
}

function Detail({ basket, ...actions }: Actions & { basket: Basket }) {
  const f = useBasketFacts(basket);
  return (
    <section aria-label={basket.name} className="flex min-w-0 flex-col gap-5 rounded-xl border bg-card p-6">
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold">{basket.name}</h2>
          <p className="text-sm text-muted-foreground">{f.kind}</p>
        </div>
        <BasketActions basket={basket} {...actions} />
      </header>
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Chains</dt>
          <dd>
            <Chains facts={f} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Used by</dt>
          <dd>
            {f.users.length === 0
              ? "No strategy"
              : f.users.map((s) => (
                  <Link key={s.id} to={`/strategies?edit=${s.id}`} className="mr-3 underline-offset-4 hover:underline">
                    {s.name}
                  </Link>
                ))}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Typical buy</dt>
          <dd className="tabular-nums">{formatUsd(f.batchUsd)}</dd>
        </div>
      </dl>
      <Mix assets={f.assets} className="h-3" />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Asset</TableHead>
            <TableHead>Chain</TableHead>
            <TableHead className="text-right">Share</TableHead>
            <TableHead className="text-right">Per buy</TableHead>
            <TableHead className="text-right">Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {f.assets.map((a) => (
            <TableRow key={a.address}>
              <TableCell>
                <span className="flex flex-col">
                  <AssetName a={a} />
                  {a.issue && <span className={cn("text-xs", a.issue === "costly" ? "text-warning" : "text-destructive")}>{issueText(a)}</span>}
                </span>
              </TableCell>
              <TableCell className="text-muted-foreground">{chainLabel(a.chain)}</TableCell>
              <TableCell className="text-right tabular-nums">{pct(a.bps)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatUsd(a.buyUsd)}</TableCell>
              <TableCell className="text-right tabular-nums">{a.costPct === null ? "—" : formatPct(a.costPct, { digits: 2 })}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

export function Split({ baskets, ...actions }: Actions & { baskets: Basket[] }) {
  const [id, setId] = useState<string>();
  const current = baskets.find((b) => b.id === id) ?? baskets[0];
  if (!current) return null;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <ul className="flex flex-col gap-1">
        {baskets.map((b) => (
          <Item key={b.id} basket={b} selected={b.id === current.id} onSelect={() => setId(b.id)} />
        ))}
      </ul>
      <Detail key={current.id} basket={current} {...actions} />
    </div>
  );
}
