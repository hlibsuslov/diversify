import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { WidgetId } from "./layout-model";

/**
 * Schematic pictures of each Home block for the Customize dialog: shapes drawn from tokens, never real figures,
 * addresses or balances, and nothing that fetches data. Hidden from assistive technology (the name says what it is).
 */

const line = (w: string, className?: string) => <span className={cn("block h-1.5 shrink-0 rounded-full bg-foreground/15", className)} style={{ width: w }} />;
const dot = (className?: string) => <span className={cn("block size-2.5 shrink-0 rounded-full bg-foreground/20", className)} />;

function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("flex min-w-0 items-center gap-1.5", className)}>{children}</span>;
}

function Rows({ n, children }: { n: number; children: (i: number) => ReactNode }) {
  return <>{Array.from({ length: n }, (_, i) => children(i))}</>;
}

const BAR_HEIGHTS = [40, 65, 30, 80, 55, 20, 70, 45, 90, 35, 60, 50];

const THUMBS: Record<WidgetId, () => ReactNode> = {
  status: () => (
    <>
      <svg aria-hidden="true" viewBox="0 0 100 36" preserveAspectRatio="none" className="h-9 w-full">
        <path d="M0 29 C6 15 9 29 16 25 S30 13 39 12 S49 16 58 12 S79 7 86 7 S94 5 100 3 V36 H0 Z" className="fill-primary/8" />
        <path
          d="M0 29 C6 15 9 29 16 25 S30 13 39 12 S49 16 58 12 S79 7 86 7 S94 5 100 3"
          fill="none"
          className="stroke-primary/75"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span className="grid grid-cols-4 gap-2 pb-1.5">
        <Rows n={4}>
          {(i) => (
            <Row key={i}>
              {dot("size-1.5")}
              {line("60%")}
            </Row>
          )}
        </Rows>
      </span>
    </>
  ),
  deposits: () => (
    <Rows n={2}>
      {(i) => (
        <Row key={i} className="flex-1">
          <span className="block size-5 shrink-0 rounded-sm border-2 border-dashed border-foreground/25" />
          <span className="flex flex-1 flex-col gap-1">
            {line(i ? "45%" : "60%")}
            {line("35%", "h-1 bg-foreground/10")}
          </span>
          {line("22%")}
        </Row>
      )}
    </Rows>
  ),
  holdings: () => (
    <Rows n={4}>
      {(i) => (
        <Row key={i}>
          {dot("size-2")}
          {line("18%")}
          <span className="h-1.5 flex-1 rounded-full bg-foreground/10">
            <span className="block h-full rounded-full bg-primary/50" style={{ width: `${[70, 45, 30, 15][i]}%` }} />
          </span>
        </Row>
      )}
    </Rows>
  ),
  strategies: () => (
    <Rows n={3}>
      {(i) => (
        <Row key={i}>
          <span className="flex flex-1 flex-col gap-1">
            {line(["55%", "40%", "48%"][i] ?? "40%")}
            {line("30%", "h-1 bg-foreground/10")}
          </span>
          <span className={cn("flex h-2.5 w-5 shrink-0 rounded-full p-0.5", i === 1 ? "bg-foreground/15" : "justify-end bg-foreground/35")}>
            <span className="block size-1.5 rounded-full bg-card" />
          </span>
        </Row>
      )}
    </Rows>
  ),
  recent: () => (
    <Rows n={4}>
      {(i) => (
        <Row key={i}>
          {dot(i === 2 ? "size-2 bg-danger/50" : "size-2 bg-success/60")}
          {line(["40%", "32%", "45%", "36%"][i] ?? "40%")}
          <span className="flex-1" />
          {line("15%")}
        </Row>
      )}
    </Rows>
  ),
  network: () => (
    <Row className="flex-1 flex-wrap content-center gap-2">
      <Rows n={4}>
        {(i) => (
          <span key={i} className="flex items-center gap-1.5 px-1.5 py-1">
            {dot("size-1.5 bg-success/70")}
            {line("1.25rem", "h-1")}
          </span>
        )}
      </Rows>
    </Row>
  ),
  gas: () => (
    <Rows n={3}>
      {(i) => (
        <Row key={i}>
          {dot("size-2")}
          {line("25%")}
          <span className="h-1.5 flex-1 rounded-full bg-foreground/10">
            <span className={cn("block h-full rounded-full", i === 2 ? "bg-warning/60" : "bg-foreground/30")} style={{ width: `${[80, 55, 12][i]}%` }} />
          </span>
        </Row>
      )}
    </Rows>
  ),
  watchlist: () => (
    <Rows n={4}>
      {(i) => (
        <Row key={i}>
          {dot("size-2")}
          {line("22%")}
          <span className="flex-1" />
          {line("18%", "bg-foreground/25")}
          {line("10%")}
        </Row>
      )}
    </Rows>
  ),
  buysChart: () => (
    <span className="flex flex-1 items-end gap-1 border-b border-foreground/15">
      {BAR_HEIGHTS.map((h, i) => (
        <span key={i} className="block flex-1 rounded-t-sm bg-primary/40" style={{ height: `${h}%` }} />
      ))}
    </span>
  ),
  pots: () => (
    <Rows n={2}>
      {(i) => (
        <span key={i} className="flex flex-1 flex-col justify-center gap-1">
          <Row>
            {line(i ? "35%" : "45%")}
            <span className="flex-1" />
            {line("15%")}
          </Row>
          <span className="h-1.5 rounded-full bg-foreground/10">
            <span className="block h-full rounded-full bg-primary/50" style={{ width: i ? "35%" : "70%" }} />
          </span>
        </span>
      )}
    </Rows>
  ),
  nextBuys: () => (
    <Rows n={3}>
      {(i) => (
        <Row key={i}>
          <span className="block size-2.5 shrink-0 rounded-full border-2 border-foreground/25" />
          {line(["45%", "38%", "50%"][i] ?? "40%")}
          <span className="flex-1" />
          {line("16%")}
        </Row>
      )}
    </Rows>
  ),
  feeSpend: () => (
    <>
      {line("35%", "h-2.5 bg-foreground/25")}
      <Rows n={2}>
        {(i) => (
          <Row key={i}>
            {line("18%", "h-1")}
            <span className="h-2 flex-1 rounded-full bg-foreground/10">
              <span className={cn("block h-full rounded-full", i ? "bg-foreground/25" : "bg-primary/50")} style={{ width: i ? "45%" : "65%" }} />
            </span>
          </Row>
        )}
      </Rows>
    </>
  ),
  movers: () => (
    <Rows n={4}>
      {(i) => (
        <Row key={i}>
          {dot("size-2")}
          {line("24%")}
          <span className="flex-1" />
          <span className={cn("block h-1.5 w-[14%] rounded-full", i < 2 ? "bg-success/50" : "bg-danger/40")} />
        </Row>
      )}
    </Rows>
  ),
};

export function WidgetThumb({ id, className, style }: { id: WidgetId; className?: string; style?: CSSProperties }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex h-16 flex-col justify-between gap-1.5 overflow-hidden px-1.5 py-0.5",
        id === "status" && "h-[4.5rem]",
        id === "network" && "h-8",
        className,
      )}
      style={style}
    >
      {THUMBS[id]()}
    </span>
  );
}
