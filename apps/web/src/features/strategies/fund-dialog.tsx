import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckIcon, InboxIcon, TriangleAlertIcon } from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { formatUnits, parseUnits, type FundingSource, type Strategy } from "@diversify/shared";
import { Modal } from "@/components/common/modal";
import { TokenIcon } from "@/components/common/token-icon";
import { LoadingRows } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { saysStarted } from "@/features/live/toast-mood";
import { useFundStrategy, useFunding } from "@/hooks/use-strategies";
import { formatUsd, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";
import { describedBy, Heading, SettingRow } from "./strategy-ui";

interface Props {
  strategy: Strategy | null;
  live: boolean;
  onClose: () => void;
}

/** Puts money that already sits on the strategy's wallet into its pot, and by default buys right away. */
export function FundDialog({ strategy, live, onClose }: Props) {
  const t = useT();
  const funding = useFunding(strategy?.id ?? null);
  const fund = useFundStrategy();
  const sources = (funding.data ?? []).filter((f) => f.available !== "0");
  const unread = (funding.data ?? []).filter((f) => f.unread);
  const [asset, setAsset] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [max, setMax] = useState(true);
  const [runNow, setRunNow] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!strategy) return;
    setAsset(null);
    setAmount("");
    setMax(true);
    setRunNow(true);
    setError(null);
  }, [strategy]);
  useEffect(() => {
    if (!asset && sources[0]) setAsset(sources[0].asset);
  }, [asset, sources]);

  const selected = sources.find((f) => f.asset === asset);
  const shown = (f: FundingSource) => formatUnits(f.available, f.decimals, 6);

  async function submit() {
    if (!strategy || !selected) return;
    setError(null);
    let base = selected.available;
    if (!max) {
      try {
        base = parseUnits(normalizeDecimal(amount), selected.decimals).toString();
      } catch {
        return setError(t("strategies.fund.badAmount"));
      }
      if (BigInt(base) <= 0n) return setError(t("strategies.fund.badAmount"));
      if (BigInt(base) > BigInt(selected.available)) return setError(t("strategies.fund.tooMuch"));
    }
    try {
      const res = await fund.mutateAsync({ id: strategy.id, asset: selected.asset, amount: max ? "max" : base, runNow });
      if (res.executions) saysStarted(strategy.id, t("strategies.fund.buying"));
      else toast.success(t("strategies.fund.added"), { description: serverText(res.waitingReason) ?? undefined });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Modal
      open={strategy !== null}
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={t("strategies.fund.title")}
      description={strategy?.name}
      footer={
        <>
          <Button variant="outline" size="lg" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button size="lg" variant={live && runNow ? "destructive" : "default"} disabled={!selected || fund.isPending} onClick={() => void submit()}>
            {fund.isPending && <Spinner data-icon="inline-start" />}
            {t(runNow ? "strategies.fund.buyNow" : "strategies.fund.addToPot")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <section className="flex flex-col gap-2.5">
          <Heading>{t("strategies.fund.source")}</Heading>
          {funding.isPending ? (
            <LoadingRows rows={3} />
          ) : sources.length === 0 ? (
            unread.length === 0 && (
              <p className="flex items-start gap-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                <InboxIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {t("strategies.fund.nothing")}
              </p>
            )
          ) : (
            <RadioGroupPrimitive.Root value={asset ?? ""} onValueChange={setAsset} aria-label={t("strategies.fund.source")} className="flex flex-col gap-2">
              {sources.map((f) => (
                <RadioGroupPrimitive.Item
                  key={f.asset}
                  value={f.asset}
                  className="group/source flex w-full items-center gap-3 rounded-xl border bg-background p-3 text-left outline-none transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:ring-1 data-[state=checked]:ring-primary dark:data-[state=checked]:bg-primary/15"
                >
                  <TokenIcon chain={strategy!.chain} asset={f.asset} symbol={f.symbol} size="md" />
                  <span className="flex-1 font-medium">{f.symbol}</span>
                  <span className="flex flex-col items-end leading-tight">
                    <span className="tabular-nums">{shown(f)}</span>
                    {f.availableUsd !== null && <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(f.availableUsd)}</span>}
                  </span>
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center rounded-full border border-input text-primary-foreground group-data-[state=checked]/source:border-primary group-data-[state=checked]/source:bg-primary"
                  >
                    <RadioGroupPrimitive.Indicator>
                      <CheckIcon className="size-3" />
                    </RadioGroupPrimitive.Indicator>
                  </span>
                </RadioGroupPrimitive.Item>
              ))}
            </RadioGroupPrimitive.Root>
          )}
          {unread.length > 0 && (
            <p className="text-sm text-muted-foreground">{t("strategies.fund.unread", { coins: unread.map((f) => f.symbol).join(", ") })}</p>
          )}
        </section>

        {selected && (
          <SettingRow id="fund-amount" label={t("strategies.fund.amount")} error={error ?? undefined} layout="stack">
            <InputGroup>
              <InputGroupInput
                id="fund-amount"
                inputMode="decimal"
                autoComplete="off"
                value={max ? shown(selected) : amount}
                aria-invalid={Boolean(error)}
                aria-describedby={describedBy("fund-amount", Boolean(error), false)}
                className="tabular-nums"
                onChange={(e) => {
                  setMax(false);
                  setAmount(e.target.value);
                }}
              />
              <InputGroupAddon align="inline-end">
                <span className="text-muted-foreground">{selected.symbol}</span>
                <InputGroupButton onClick={() => setMax(true)} aria-pressed={max}>
                  {t("strategies.fund.max")}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </SettingRow>
        )}

        <div className="flex items-start gap-4 rounded-xl bg-muted/50 p-3.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <FieldLabel htmlFor="fund-run">{t("strategies.fund.runNow")}</FieldLabel>
            <p id="fund-run-help" className="text-xs leading-snug text-pretty text-muted-foreground">
              {t("strategies.fund.runNowHelp")}
            </p>
          </div>
          <Switch id="fund-run" className="mt-0.5" checked={runNow} onCheckedChange={setRunNow} aria-describedby="fund-run-help" />
        </div>
        <p className={cn("flex items-start gap-2 text-sm", live ? "text-destructive" : "text-muted-foreground")}>
          {live && <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
          {t(live ? "strategies.fund.live" : "strategies.fund.paper")}
        </p>
      </div>
    </Modal>
  );
}
