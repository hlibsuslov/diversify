import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import type { Analytics } from "@diversify/shared";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { formatCompactUsd, formatDay, formatUsd, withDollar } from "@/lib/format";
import { useT } from "@/lib/i18n";

const axisMoney = (v: number) => (v === 0 ? withDollar("0") : formatCompactUsd(v).replace(/[.,]00(?!\d)/, ""));

export function VolumeChart({ data }: { data: Analytics["daily"] }) {
  const t = useT();
  const volumeConfig = { volumeUsd: { label: t("analytics.volume"), color: "var(--chart-1)" } } satisfies ChartConfig;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("analytics.dailyVolume")}</CardTitle>
        <CardDescription>{t("analytics.dailyVolumeDesc")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={volumeConfig} className="aspect-auto h-64 w-full" role="img" aria-label={t("analytics.volumeChart")}>
          <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} tickFormatter={formatDay} />
            <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={axisMoney} />
            <ChartTooltip
              cursor={{ fill: "var(--muted)" }}
              content={<ChartTooltipContent labelFormatter={(_, p) => formatDay(String(p[0]?.payload?.day ?? ""))} formatter={(v) => formatUsd(Number(v))} />}
            />
            <Bar dataKey="volumeUsd" fill="var(--color-volumeUsd)" radius={[3, 3, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}

export function FeesChart({ data }: { data: Analytics["daily"] }) {
  const t = useT();
  const feesConfig = { feesUsd: { label: t("analytics.fees"), color: "var(--chart-2)" } } satisfies ChartConfig;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{t("analytics.dailyFees")}</CardTitle>
        <CardDescription>{t("analytics.dailyFeesDesc")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChartContainer config={feesConfig} className="aspect-auto h-64 w-full" role="img" aria-label={t("analytics.feesChart")}>
          <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} tickFormatter={formatDay} />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={48}
              tickFormatter={(v: number) => (v === 0 ? withDollar("0") : formatUsd(v).replace(/[.,]00(?!\d)/, ""))}
            />
            <ChartTooltip
              content={<ChartTooltipContent labelFormatter={(_, p) => formatDay(String(p[0]?.payload?.day ?? ""))} formatter={(v) => formatUsd(Number(v))} />}
            />
            <Line dataKey="feesUsd" type="monotone" stroke="var(--color-feesUsd)" strokeWidth={2} dot={false} />
          </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
