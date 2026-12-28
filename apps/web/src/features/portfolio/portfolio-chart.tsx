import type { ReactNode } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import type { PortfolioPoint } from "@diversify/shared";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatCompactUsd, formatDay, formatPriceUsd, formatUsd, withDollar } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { type PricePoint, signedUsd } from "./portfolio-model";

export type ChartView = "value" | "profit";

const axisUsd = (v: number) => (v === 0 ? withDollar("0") : v < 0 ? `−${formatCompactUsd(-v)}` : formatCompactUsd(v)).replace(/[.,]00(?!\d)/, "");
/** `tabular-nums` is also what privacy mode blurs. */
const MONEY_TICK = { className: "tabular-nums" };
const MARGIN = { left: 0, right: 8, top: 8, bottom: 0 };
const X_AXIS = { dataKey: "day", tickLine: false, axisLine: false, tickMargin: 8, minTickGap: 40, tickFormatter: formatDay } as const;
const Y_AXIS = { tickLine: false, axisLine: false, width: 56, tick: MONEY_TICK } as const;

function Key({ className }: { className: string }) {
  return <span aria-hidden="true" className={cn("h-0.5 w-3 shrink-0 rounded-full", className)} />;
}

/** The figures of one day: the value leads, its name follows. */
function DayCard({ day, rows }: { day: string; rows: { label: string; value: string; mark?: string }[] }) {
  return (
    <div className="grid min-w-40 gap-1.5 rounded-xl bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-lg ring-1 ring-foreground/10">
      <p className="text-muted-foreground">{formatDay(day)}</p>
      {rows.map((r) => (
        <p key={r.label} className="flex items-center gap-2">
          {r.mark && <Key className={r.mark} />}
          <span className="font-semibold tabular-nums">{r.value}</span>
          <span className="ml-auto pl-3 text-muted-foreground">{r.label}</span>
        </p>
      ))}
    </div>
  );
}

function Legend({ items }: { items: { mark: string; label: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-2">
          <Key className={i.mark} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** What the portfolio was worth each day against the money put in, or the difference of the two. */
export function PortfolioChart({ points, view, label }: { points: PortfolioPoint[]; view: ChartView; label: string }) {
  const t = useT();
  const data = points.map((p) => ({ ...p, profit: p.valueUsd - p.investedUsd }));
  const names = { value: t("portfolio.worth"), invested: t("portfolio.putIn"), profit: t("portfolio.profit") };
  const config = {
    valueUsd: { label: names.value, color: "var(--chart-1)" },
    investedUsd: { label: names.invested, color: "var(--chart-2)" },
    profit: { label: names.profit, color: "var(--chart-1)" },
  } satisfies ChartConfig;
  // A line needs two days; the first one is a dot.
  const dot = data.length === 1 ? { r: 4, fill: "var(--chart-1)", strokeWidth: 0 } : false;

  return (
    <div className="flex flex-col gap-3">
      <ChartContainer config={config} className="aspect-auto h-64 w-full xl:h-72" role="img" aria-label={label}>
        <ComposedChart data={data} margin={MARGIN}>
          <CartesianGrid vertical={false} />
          <XAxis {...X_AXIS} />
          <YAxis {...Y_AXIS} tickFormatter={axisUsd} />
          <ChartTooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
              if (!active || !p) return null;
              return (
                <DayCard
                  day={p.day}
                  rows={[
                    { label: names.value, value: formatUsd(p.valueUsd), ...(view === "value" && { mark: "bg-chart-1" }) },
                    { label: names.invested, value: formatUsd(p.investedUsd), ...(view === "value" && { mark: "bg-chart-2" }) },
                    { label: names.profit, value: signedUsd(p.profit), ...(view === "profit" && { mark: "bg-chart-1" }) },
                  ]}
                />
              );
            }}
          />
          {view === "value" ? (
            <Line dataKey="investedUsd" type="linear" stroke="var(--color-investedUsd)" strokeWidth={2} dot={false} isAnimationActive={false} />
          ) : (
            <ReferenceLine y={0} stroke="var(--border)" />
          )}
          <Area
            dataKey={view === "value" ? "valueUsd" : "profit"}
            type="linear"
            stroke="var(--chart-1)"
            strokeWidth={2}
            fill="var(--chart-1)"
            fillOpacity={0.1}
            dot={dot}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ChartContainer>
      {view === "value" && (
        <Legend
          items={[
            { mark: "bg-chart-1", label: names.value },
            { mark: "bg-chart-2", label: names.invested },
          ]}
        />
      )}
    </div>
  );
}

/** One asset: its price, the average price paid so far, and a dot for every day it was bought. */
export function PriceChart({ points, label, note }: { points: PricePoint[]; label: string; note?: ReactNode }) {
  const t = useT();
  const names = { price: t("portfolio.price"), average: t("portfolio.averagePaid"), paid: t("portfolio.bought") };
  const config = {
    price: { label: names.price, color: "var(--chart-1)" },
    average: { label: names.average, color: "var(--chart-2)" },
    paid: { label: names.paid, color: "var(--chart-1)" },
  } satisfies ChartConfig;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ChartContainer config={config} className="aspect-auto h-48 w-full" role="img" aria-label={label}>
        <ComposedChart data={points} margin={MARGIN}>
          <CartesianGrid vertical={false} />
          <XAxis {...X_AXIS} />
          <YAxis {...Y_AXIS} domain={["auto", "auto"]} tickFormatter={(v: number) => formatPriceUsd(v)} />
          <ChartTooltip
            isAnimationActive={false}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as PricePoint | undefined;
              if (!active || !p) return null;
              return (
                <DayCard
                  day={p.day}
                  rows={[
                    { label: names.price, value: formatPriceUsd(p.price), mark: "bg-chart-1" },
                    { label: names.average, value: formatPriceUsd(p.average), mark: "bg-chart-2" },
                    ...(p.paid === null ? [] : [{ label: names.paid, value: `${formatUsd(p.spent)} @ ${formatPriceUsd(p.paid)}` }]),
                  ]}
                />
              );
            }}
          />
          <Line dataKey="average" type="stepAfter" stroke="var(--color-average)" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line dataKey="price" type="linear" stroke="var(--color-price)" strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line
            dataKey="paid"
            stroke="none"
            dot={{ r: 4.5, fill: "var(--chart-1)", stroke: "var(--card)", strokeWidth: 2 }}
            activeDot={{ r: 5.5, fill: "var(--chart-1)", stroke: "var(--card)", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
        <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          <li className="flex items-center gap-2">
            <Key className="bg-chart-1" />
            {names.price}
          </li>
          <li className="flex items-center gap-2">
            <Key className="bg-chart-2" />
            {names.average}
          </li>
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 rounded-full bg-chart-1" />
            {names.paid}
          </li>
        </ul>
        {note}
      </div>
    </div>
  );
}
