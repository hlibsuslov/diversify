import { CASH } from "@diversify/shared";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AssetName, issueColor } from "./basket-asset";
import type { AssetFact } from "./basket-facts";

/** From this many assets the table splits into two side by side, so a full basket still fits a screen. */
const TWO_COLUMNS = 9;

function Assets({ assets, chains, buyHead }: { assets: AssetFact[]; chains: boolean; buyHead: string }) {
  const t = useT();
  const cost = (a: AssetFact) => {
    if (a.address === CASH) return "—";
    if (a.issue === "halted") return t("baskets.table.haltedShort");
    if (a.issue === "no_market") return t("baskets.table.noMarketShort");
    return a.costPct === null ? t("baskets.table.notMeasured") : formatPct(a.costPct, { digits: 2 });
  };
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("baskets.table.asset")}</TableHead>
          {chains && <TableHead>{t("baskets.page.chain")}</TableHead>}
          <TableHead className="text-right">{t("baskets.table.share")}</TableHead>
          <TableHead className="text-right">{buyHead}</TableHead>
          <TableHead className="text-right">{t("baskets.table.cost")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {assets.map((a) => (
          <TableRow key={`${a.chain}:${a.address}`}>
            <TableCell>
              <AssetName asset={a} />
            </TableCell>
            {chains && <TableCell className="text-muted-foreground">{chainShortName(a.chain)}</TableCell>}
            <TableCell className="text-right tabular-nums">{formatPct(a.bps / 100, { digits: a.bps % 100 === 0 ? 0 : 1 })}</TableCell>
            <TableCell className="text-right tabular-nums">{formatUsd(a.buyUsd)}</TableCell>
            <TableCell className={cn("text-right tabular-nums", a.issue ? issueColor(a.issue) : a.costPct === null && "text-muted-foreground")}>
              {cost(a)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function BasketRowDetails({ assets, chains, buyHead }: { assets: AssetFact[]; chains: boolean; buyHead: string }) {
  const half = Math.ceil(assets.length / 2);
  const parts = assets.length < TWO_COLUMNS ? [assets] : [assets.slice(0, half), assets.slice(half)];
  return (
    <div className={cn("grid gap-x-10", parts.length > 1 && "xl:grid-cols-2")}>
      {parts.map((part) => (
        <Assets key={part[0]?.address} assets={part} chains={chains} buyHead={buyHead} />
      ))}
    </div>
  );
}
