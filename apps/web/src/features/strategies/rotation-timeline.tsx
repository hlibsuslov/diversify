import type { Basket } from "@diversify/shared";
import { formatDate } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { rotationPosition, type Period } from "./rotation";

interface Props {
  period: Period;
  anchor: string;
  baskets: (Basket | undefined)[];
}

const CYCLE = { day: "strategies.allocation.cycleDay", week: "strategies.allocation.cycleWeek", month: "strategies.allocation.cycleMonth" } as const;

/** One line on where the rotation is now and when it switches next. */
export function RotationNote({ period, anchor, baskets }: Props) {
  const t = useT();
  if (baskets.length < 2) return null;
  const start = new Date(`${anchor}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) return null;
  const pos = rotationPosition(start, new Date(), period, baskets.length);
  return (
    <p className="text-sm text-muted-foreground">
      {pos.current === -1
        ? t("strategies.allocation.startsOn", { date: formatDate(start.toISOString()), name: baskets[0]?.name ?? t("strategies.allocation.firstBasket") })
        : t("strategies.allocation.nowOn", {
            current: baskets[pos.current]?.name ?? t("strategies.allocation.anyBasket"),
            next: baskets[pos.next]?.name ?? t("strategies.allocation.nextBasket"),
            date: formatDate(pos.nextSwitch.toISOString()),
            cycle: t.plural(CYCLE[period], baskets.length),
          })}
    </p>
  );
}
