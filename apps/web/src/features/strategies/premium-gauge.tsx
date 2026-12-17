import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const pct = (value: number) => formatPct(value, { digits: Number.isInteger(value) ? 0 : 1 });

/**
 * The premium limit drawn on a scale from 0%: up to the limit a stock buys, past it it waits; one stock's premium is marked on it
 * (the strategy's own when one waits on it, else the IBMx example), with what the limit does to it. `text` says the same in words,
 * for screen readers.
 */
export function PremiumGauge({ limit, sample, text }: { limit: number; sample: { symbol: string; premiumPct: number }; text: string }) {
  const t = useT();
  const top = Math.max(limit, sample.premiumPct, 0.5) * 1.4;
  const at = (v: number) => `${Math.min(100, (Math.max(0, v) / top) * 100).toFixed(2)}%`;
  const buys = sample.premiumPct <= limit;
  return (
    <div className="flex flex-col gap-1.5 pt-1">
      <div aria-hidden="true" className="relative h-2 rounded-full bg-foreground/10">
        <span className="absolute inset-y-0 left-0 rounded-l-full bg-success/70" style={{ width: at(limit) }} />
        <span className="absolute -top-1 -bottom-1 w-0.5 rounded-full bg-foreground/60" style={{ left: `calc(${at(limit)} - 1px)` }} />
        <span
          className={cn(
            "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background",
            buys ? "bg-success" : "bg-warning",
          )}
          style={{ left: at(sample.premiumPct) }}
        />
      </div>
      <div aria-hidden="true" className="relative h-4 text-[11px] leading-none text-muted-foreground tabular-nums">
        <span className="absolute left-0">0%</span>
        <span className="absolute -translate-x-1/2" style={{ left: at(limit) }}>
          {pct(limit)}
        </span>
      </div>
      <p className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className={cn("inline-block size-2 rounded-full", buys ? "bg-success" : "bg-warning")} aria-hidden="true" />
        <span aria-hidden="true" className="font-medium tabular-nums">
          {sample.symbol} {pct(sample.premiumPct)}
        </span>
        <span aria-hidden="true" className="text-muted-foreground">
          → {buys ? t("strategies.stockPolicy.gauge.buys") : t("strategies.stockPolicy.gauge.waits")}
        </span>
        <span className="sr-only">{text}</span>
      </p>
    </div>
  );
}
