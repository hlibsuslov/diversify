import { useState, type FormEvent } from "react";
import { StableCoin, type ChainKey, type LanePreview, type LaneScenario } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FigureHeader } from "@/components/common/secret-header";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ChainIcon } from "@/components/common/chain-icon";
import { useLanePreview } from "@/hooks/use-crosschain";
import { MAINNET_KEYS, chainName } from "@/lib/chains";
import { formatFeeUsd, formatPct, formatUsd, formatUsdWhole, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The deposit sizes compared: what this installation's deposits are, so the table fits a phone. */
const OWNER_SIZES = [3, 5, 10, 100] as const;
const DEFAULT_WEIGHTS: Partial<Record<ChainKey, string>> = { solana: "60", ethereum: "20", bsc: "20" };

/**
 * A basket spread over several chains: how one deposit splits by chain, what moving each share costs, and what the same basket
 * costs fed from every stablecoin of its chains. Read-only arithmetic: nothing is sent.
 */
export function ChainLanesDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [weights, setWeights] = useState<Partial<Record<ChainKey, string>>>(DEFAULT_WEIGHTS);
  const [chain, setChain] = useState<ChainKey>("solana");
  const [coin, setCoin] = useState<StableCoin>("USDT");
  const [amount, setAmount] = useState("5");
  const [formError, setFormError] = useState<string | null>(null);
  const preview = useLanePreview();

  function submit(e: FormEvent) {
    e.preventDefault();
    const usd = Number(normalizeDecimal(amount));
    const shares = MAINNET_KEYS.map((k) => ({ chain: k, bps: Math.round(Number(normalizeDecimal(weights[k] ?? "0")) * 100) })).filter(
      (s) => Number.isFinite(s.bps) && s.bps > 0,
    );
    if (shares.reduce((s, x) => s + x.bps, 0) !== 10_000) return setFormError(t("settings.crossChain.lanes.weightsError"));
    if (!Number.isFinite(usd) || usd <= 0) return setFormError(t("settings.crossChain.lanes.amountError"));
    setFormError(null);
    preview.mutate({ shares, deposit: { chain, coin, usd }, sizesUsd: [...OWNER_SIZES] });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="lg">
          {t("settings.crossChain.lanes.trigger")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <FigureHeader mood="check" live={preview.isPending || "once"} small title={t("settings.crossChain.lanes.title")}>
          {t("settings.crossChain.lanes.desc")}
        </FigureHeader>
        <form onSubmit={submit} className="flex min-w-0 flex-col gap-4" noValidate>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">{t("settings.crossChain.lanes.weights")}</legend>
            <div className="grid grid-cols-3 gap-2 *:min-w-0">
              {MAINNET_KEYS.map((k) => (
                <Field key={k}>
                  <FieldLabel htmlFor={`lane-${k}`} className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
                    <ChainIcon chain={k} size={14} />
                    <span className="truncate">{chainName(k)}</span>
                  </FieldLabel>
                  <Input
                    id={`lane-${k}`}
                    inputMode="decimal"
                    value={weights[k] ?? ""}
                    placeholder="0"
                    onChange={(e) => setWeights((w) => ({ ...w, [k]: e.target.value }))}
                    className="tabular-nums"
                    aria-describedby="lane-pct"
                  />
                </Field>
              ))}
            </div>
            <span id="lane-pct" className="sr-only">
              %
            </span>
          </fieldset>
          <FieldGroup className="grid gap-4 sm:grid-cols-3">
            <Field>
              <FieldLabel htmlFor="lane-chain">{t("settings.crossChain.lanes.deposit")}</FieldLabel>
              <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
                <SelectTrigger id="lane-chain" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {MAINNET_KEYS.map((k) => (
                      <SelectItem key={k} value={k}>
                        <span className="flex items-center gap-2">
                          <ChainIcon chain={k} size={14} />
                          {chainName(k)}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel id="lane-coin">{t("settings.crossChain.lanes.coin")}</FieldLabel>
              <SegmentedControl aria-labelledby="lane-coin" value={coin} onValueChange={(v) => setCoin(v as StableCoin)}>
                {StableCoin.options.map((c) => (
                  <SegmentedControlItem key={c} value={c}>
                    {c}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </Field>
            <Field>
              <FieldLabel htmlFor="lane-amount">{t("settings.crossChain.lanes.amount")}</FieldLabel>
              <Input id="lane-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular-nums" />
            </Field>
          </FieldGroup>
          {formError && <p className="text-sm text-destructive">{formError}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={preview.isPending}>
              {preview.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.crossChain.lanes.run")}
            </Button>
          </div>
        </form>
        {preview.isError && (
          <Alert variant="danger">
            <AlertDescription>{preview.error instanceof Error ? preview.error.message : t("settings.crossChain.lanes.failed")}</AlertDescription>
          </Alert>
        )}
        {preview.data && <LanesResult result={preview.data} />}
      </DialogContent>
    </Dialog>
  );
}

function LanesResult({ result }: { result: LanePreview }) {
  const t = useT();
  const { plan } = result;
  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="lanes-result">
      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t("settings.crossChain.lanes.split")}</h3>
        <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
          {plan.lanes.map((l, i) => (
            <span key={l.chain} className={cn("h-full", LANE_TONES[i % LANE_TONES.length])} style={{ width: `${l.bps / 100}%` }} />
          ))}
        </div>
        <ul className="flex flex-col gap-1.5 text-sm">
          {plan.lanes.map((l) => {
            const move = plan.transfers.find((x) => x.to.chain === l.chain);
            const wait = plan.waits.find((x) => x.toChain === l.chain);
            return (
              <li key={l.chain} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <ChainIcon chain={l.chain} size={14} />
                <span className="font-medium">{chainName(l.chain)}</span>
                <span className="tabular-nums text-muted-foreground">
                  {formatPct(l.bps / 100, { digits: 0 })} · {formatUsd(l.usd)}
                </span>
                <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1 tabular-nums">
                  {l.local && <Badge variant="neutral">{t("settings.crossChain.lanes.stays")}</Badge>}
                  {move && (
                    <>
                      <span className="text-muted-foreground">
                        {move.from.coin} → {move.to.coin} · {move.providers.map((p) => t(`settings.crossChain.lanes.provider.${p}`)).join(" + ")}
                      </span>
                      <span>
                        {formatFeeUsd(move.costUsd)} ({formatPct(move.costPct)})
                      </span>
                      {!move.executable && <Badge variant="warning">{t("settings.crossChain.lanes.planOnly")}</Badge>}
                    </>
                  )}
                  {wait && (
                    <Badge variant="neutral">
                      {wait.minTransferUsd === null
                        ? t("settings.crossChain.lanes.never")
                        : t("settings.crossChain.lanes.waitsUntil", { usd: formatUsd(wait.minTransferUsd) })}
                    </Badge>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="text-sm tabular-nums">
          <span className="text-muted-foreground">{t("settings.crossChain.lanes.cost")}: </span>
          {formatFeeUsd(plan.costUsd)} ({formatPct(plan.costPct)})
        </p>
      </section>
      <ScenarioTable result={result} />
      <p className="text-xs text-muted-foreground">{t("settings.crossChain.lanes.direct")}</p>
    </div>
  );
}

const LANE_TONES = ["bg-primary", "bg-primary/60", "bg-primary/30"];

/** Rows: where the deposit lands; columns: its size; a cell: the share of each deposit it costs over time. */
function ScenarioTable({ result }: { result: LanePreview }) {
  const t = useT();
  const sizes = [...new Set(result.scenarios.map((s) => s.usd))];
  const rows = new Map<string, LaneScenario[]>();
  for (const s of result.scenarios) {
    const k = `${s.deposit.chain}:${s.deposit.coin}`;
    rows.set(k, [...(rows.get(k) ?? []), s]);
  }
  // The cheapest deposit asset at the largest size.
  const last = sizes[sizes.length - 1];
  const best = [...result.scenarios]
    .filter((s) => s.usd === last && s.steadyCostPct !== null)
    .sort((a, b) => (a.steadyCostPct ?? 0) - (b.steadyCostPct ?? 0))[0];
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">{t("settings.crossChain.lanes.scenarios")}</h3>
      <p className="text-xs text-muted-foreground">{t("settings.crossChain.lanes.scenariosHelp", { pct: formatPct(result.maxFeePct) })}</p>
      <div className="overflow-x-auto border-t border-border/70">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-xs text-muted-foreground">
              <th scope="col" className="px-2 py-2 sm:px-3 text-left font-normal">
                {t("settings.crossChain.lanes.depositCol")}
              </th>
              {sizes.map((s) => (
                <th key={s} scope="col" className="px-2 py-2 sm:px-3 text-right font-normal tabular-nums">
                  {formatUsdWhole(s)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...rows.entries()].map(([k, cells]) => {
              const [chain, coin] = k.split(":") as [ChainKey, string];
              const isBest = best && best.deposit.chain === chain && best.deposit.coin === coin;
              return (
                <tr key={k} className={cn("border-b last:border-0", isBest && "bg-accent/40")}>
                  <th scope="row" className="px-2 py-2 sm:px-3 text-left font-normal">
                    <span className="flex items-center gap-2">
                      <ChainIcon chain={chain} size={14} />
                      {coin}
                    </span>
                  </th>
                  {sizes.map((size) => {
                    const c = cells.find((x) => x.usd === size);
                    return (
                      <td key={size} className="px-2 py-2 sm:px-3 text-right tabular-nums">
                        {c ? (c.steadyCostPct === null ? "—" : formatPct(c.steadyCostPct)) : ""}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
