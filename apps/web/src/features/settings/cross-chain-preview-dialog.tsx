import { useState, type FormEvent } from "react";
import type { BridgeSpeed, ChainKey, CrossChainPreview, RouteOption } from "@diversify/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FigureHeader } from "@/components/common/secret-header";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ChainIcon } from "@/components/common/chain-icon";
import { useCrossChainPreview } from "@/hooks/use-crosschain";
import { MAINNET_KEYS, chainName } from "@/lib/chains";
import { formatPct, formatUsd, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";

/** Compares ways to put money into a tokenized share across chains. Read-only: nothing is sent, signed or approved. */
export function CrossChainPreviewDialog() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [chain, setChain] = useState<ChainKey>("ethereum");
  const [amount, setAmount] = useState("100");
  const [ticker, setTicker] = useState("");
  const [speed, setSpeed] = useState<BridgeSpeed>("standard");
  const [formError, setFormError] = useState<string | null>(null);
  const preview = useCrossChainPreview();

  function submit(e: FormEvent) {
    e.preventDefault();
    const amountUsd = Number(normalizeDecimal(amount));
    if (!Number.isFinite(amountUsd) || amountUsd <= 0 || ticker.trim() === "") return setFormError(t("settings.crossChain.preview.fill"));
    setFormError(null);
    preview.mutate({ sourceChain: chain, amountUsd, target: { underlying: ticker.trim() }, speed });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="lg">
          {t("settings.crossChain.preview.trigger")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <FigureHeader mood="check" live={preview.isPending || "once"} small title={t("settings.crossChain.preview.title")}>
          {t("settings.crossChain.preview.desc")}
        </FigureHeader>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="ccp-chain">{t("settings.crossChain.preview.source")}</FieldLabel>
              <Select value={chain} onValueChange={(v) => setChain(v as ChainKey)}>
                <SelectTrigger id="ccp-chain" className="w-full">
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
              <FieldLabel htmlFor="ccp-amount">{t("settings.crossChain.preview.amount")}</FieldLabel>
              <Input id="ccp-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className="tabular-nums" />
            </Field>
            <Field>
              <FieldLabel htmlFor="ccp-ticker">{t("settings.crossChain.preview.share")}</FieldLabel>
              <Input id="ccp-ticker" value={ticker} onChange={(e) => setTicker(e.target.value)} placeholder="NVDA" autoCapitalize="characters" />
            </Field>
            <Field>
              <FieldLabel htmlFor="ccp-speed">{t("settings.crossChain.preview.speed")}</FieldLabel>
              <Select value={speed} onValueChange={(v) => setSpeed(v as BridgeSpeed)}>
                <SelectTrigger id="ccp-speed" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="standard">{t("settings.crossChain.preview.standard")}</SelectItem>
                    <SelectItem value="fast">{t("settings.crossChain.preview.fast")}</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          {formError && <p className="text-sm text-destructive">{formError}</p>}
          <div className="flex justify-end">
            <Button type="submit" disabled={preview.isPending}>
              {preview.isPending && <Spinner data-icon="inline-start" />}
              {t("settings.crossChain.preview.run")}
            </Button>
          </div>
        </form>
        {preview.isError && (
          <Alert variant="danger">
            <AlertDescription>{preview.error instanceof Error ? preview.error.message : t("settings.crossChain.preview.failed")}</AlertDescription>
          </Alert>
        )}
        {preview.data && <PreviewResult result={preview.data} />}
      </DialogContent>
    </Dialog>
  );
}

function PreviewResult({ result }: { result: CrossChainPreview }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      {!result.settings.enabled && (
        <Alert variant="info">
          <AlertDescription>{t("settings.crossChain.preview.off")}</AlertDescription>
        </Alert>
      )}
      <ul className="flex flex-col gap-2">
        {result.options.map((o, i) => (
          <RouteCard
            key={`${o.kind}-${i}`}
            option={o}
            recommended={result.recommended?.kind === o.kind && i === result.options.findIndex((x) => x.kind === o.kind)}
          />
        ))}
      </ul>
      {result.recommended && (
        <p className="text-sm">
          <span className="font-medium">{t("settings.crossChain.preview.recommended")}: </span>
          {t(`settings.crossChain.preview.kind.${result.recommended.kind}`)}. {serverText(result.recommended.reason)}
        </p>
      )}
      {result.notes.map((n) => (
        <p key={n} className="text-xs text-muted-foreground">
          {serverText(n)}
        </p>
      ))}
    </div>
  );
}

function RouteCard({ option: o, recommended }: { option: RouteOption; recommended: boolean }) {
  const t = useT();
  const status = !o.feasible ? "notFeasible" : o.executable ? "canRun" : "planOnly";
  return (
    <li className={cn("flex flex-col gap-1.5 rounded-xl p-3 ring-1 ring-foreground/10", recommended && "bg-accent/40 ring-2 ring-primary/50")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{t(`settings.crossChain.preview.kind.${o.kind}`)}</span>
        <Badge variant={status === "canRun" ? "success" : status === "planOnly" ? "warning" : "neutral"}>{t(`settings.crossChain.preview.${status}`)}</Badge>
        {recommended && <Badge variant="info">{t("settings.crossChain.preview.recommended")}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{serverText(o.label)}</p>
      <dl className="grid grid-cols-3 gap-2 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("settings.crossChain.preview.cost")}</dt>
          <dd className="tabular-nums">{o.totalCostUsd === null ? "—" : `${formatUsd(o.totalCostUsd)} (${formatPct(o.totalCostPct)})`}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("settings.crossChain.preview.time")}</dt>
          <dd className="tabular-nums">{o.timeSec ? `${duration(o.timeSec.min, t)} – ${duration(o.timeSec.max, t)}` : "—"}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("settings.crossChain.preview.transactions")}</dt>
          <dd className="tabular-nums">{o.operations}</dd>
        </div>
      </dl>
      {[
        ...o.blockers.map((b) => serverText(b)),
        ...o.needs.map((n) => `${t("settings.crossChain.preview.needs")}: ${serverText(n)}`),
        ...o.risks.map((r) => serverText(r)),
      ].map((line) => (
        <p key={line} className="text-xs text-muted-foreground">
          {line}
        </p>
      ))}
    </li>
  );
}

function duration(sec: number, t: ReturnType<typeof useT>): string {
  if (sec < 90) return t("settings.crossChain.preview.seconds", { n: Math.round(sec) });
  return t("settings.crossChain.preview.minutes", { n: Math.round(sec / 60) });
}
