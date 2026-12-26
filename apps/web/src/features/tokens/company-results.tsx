import { RetryLine } from "@/components/common/states";
import { useState } from "react";
import { ColumnsIcon } from "lucide-react";
import type { AssetRepresentationGroup, StockProvider, Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChainBadge } from "@/components/common/chain-badge";
import { TokenIcon } from "@/components/common/token-icon";
import { useRepresentations } from "@/hooks/use-tokens";
import { formatCompactUsd, timeAgo } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { TradingStatusBadge } from "./availability";
import type { AssetClassFilter } from "./use-token-filters";

type Representation = AssetRepresentationGroup["representations"][number];

const issuerName = (provider: string) => PROVIDER_NAME[provider as StockProvider] ?? provider;

/** The last assessment of a representation as the table's own summary shape (its raw status is not shown here). */
const summaryOf = (r: Representation) => {
  if (!r.tradability) return null;
  const { status: _raw, tradingStatus, ...rest } = r.tradability;
  return { ...rest, status: tradingStatus };
};

/**
 * A search that names a company ("NVIDIA", "TSLA") shows its tokens grouped: one card per underlying share with every issuer's token
 * on its chain and what its last availability check says, and a comparison to put them side by side. They are different
 * instruments (issuer, rights, liquidity), so they are listed together but never merged.
 */
export function CompanyResults({
  query,
  assetClass,
  onOpen,
}: {
  query: string;
  assetClass: AssetClassFilter;
  onOpen: (token: Pick<Token, "chain" | "address">) => void;
}) {
  const t = useT();
  const groups = useRepresentations(query, { enabled: assetClass !== "crypto" });
  const [comparing, setComparing] = useState<string | null>(null);
  const shown = (groups.data ?? []).filter((g) => g.representations.length > 0);
  if (shown.length === 0) return groups.isError ? <RetryLine text={t("tokens.company.failed")} onRetry={() => void groups.refetch()} /> : null;
  const compared = shown.find((g) => g.underlying === comparing) ?? null;
  return (
    <section aria-label={t("tokens.company.heading", { query: query.trim() })} className="flex flex-col gap-2">
      <h2 className="text-sm font-medium text-muted-foreground">{t("tokens.company.heading", { query: query.trim() })}</h2>
      <ul className="grid gap-2 @container sm:grid-cols-2 min-[112.5rem]:grid-cols-[repeat(auto-fill,minmax(24rem,1fr))]">
        {shown.map((g) => (
          <li key={g.underlying} className="flex flex-col gap-2 rounded-lg border bg-card p-3" data-company={g.underlying}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 flex-col leading-tight">
                <span className="truncate font-semibold">{g.name ?? g.underlying}</span>
                <span className="text-xs text-muted-foreground">
                  {g.underlying} · {t.plural("tokens.company.tokens", g.representations.length)}
                </span>
              </div>
              {g.representations.length > 1 && (
                <Button variant="outline" size="sm" onClick={() => setComparing(g.underlying)}>
                  <ColumnsIcon data-icon="inline-start" />
                  {t("tokens.company.compare")}
                </Button>
              )}
            </div>
            <ul className="flex flex-col gap-1.5">
              {g.representations.map((r) => (
                <li key={`${r.chain}:${r.address}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <button
                    type="button"
                    onClick={() => onOpen(r)}
                    aria-label={t("tokens.table.open", { symbol: r.symbol, name: issuerName(r.provider) })}
                    className="flex items-center gap-1.5 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <TokenIcon chain={r.chain} asset={r.address} symbol={r.symbol} size="xs" />
                    {r.symbol}
                  </button>
                  <span className="text-muted-foreground">{issuerName(r.provider)}</span>
                  <ChainBadge chain={r.chain} />
                  {r.halted && <Badge variant="danger">{t("status.halted")}</Badge>}
                  <TradingStatusBadge summary={summaryOf(r)} />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>

      <Dialog open={compared !== null} onOpenChange={(open) => !open && setComparing(null)}>
        <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-4xl">
          {compared && (
            <>
              <DialogHeader>
                <DialogTitle>{t("tokens.company.compareTitle", { name: compared.name ?? compared.underlying })}</DialogTitle>
                <DialogDescription>{t("tokens.company.compareDesc")}</DialogDescription>
              </DialogHeader>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader className="[&_th]:h-9 [&_th]:text-xs [&_th]:font-normal [&_th]:text-muted-foreground">
                    <TableRow className="hover:bg-transparent">
                      <TableHead>{t("tokens.company.issuer")}</TableHead>
                      <TableHead>{t("tokens.table.chain")}</TableHead>
                      <TableHead>{t("tokens.table.token")}</TableHead>
                      <TableHead className="text-right">{t("tokens.company.multiplier")}</TableHead>
                      <TableHead className="text-right">{t("tokens.table.liquidity")}</TableHead>
                      <TableHead>{t("tokens.table.availability")}</TableHead>
                      <TableHead>{t("tokens.company.lastCheck")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {compared.representations.map((r) => (
                      <TableRow key={`${r.chain}:${r.address}`}>
                        <TableCell>{issuerName(r.provider)}</TableCell>
                        <TableCell>
                          <ChainBadge chain={r.chain} />
                        </TableCell>
                        <TableCell>
                          <button
                            type="button"
                            onClick={() => {
                              setComparing(null);
                              onOpen(r);
                            }}
                            aria-label={t("tokens.table.open", { symbol: r.symbol, name: issuerName(r.provider) })}
                            className="flex items-center gap-1.5 rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <TokenIcon chain={r.chain} asset={r.address} symbol={r.symbol} size="xs" />
                            {r.symbol}
                          </button>
                          {r.halted && (
                            <Badge variant="danger" className="ml-1.5">
                              {t("status.halted")}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{r.multiplier ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCompactUsd(r.liquidityUsd)}</TableCell>
                        <TableCell>
                          <TradingStatusBadge summary={summaryOf(r)} />
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.tradability ? timeAgo(r.tradability.checkedAt) : t("tokens.availability.state.not_checked")}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
