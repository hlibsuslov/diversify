import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { encodeQr } from "./qr";

const QUIET = 4;

/** An address as a QR code: always dark on white with the standard quiet zone, so any camera reads it in either theme. */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const path = useMemo(() => {
    try {
      const rows = encodeQr(value);
      let d = "";
      rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          if (!row[x]) continue;
          let end = x;
          while (end + 1 < row.length && row[end + 1]) end++;
          d += `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`;
          x = end;
        }
      });
      return { d, size: rows.length };
    } catch {
      return null;
    }
  }, [value]);

  if (!path) return null;
  const total = path.size + QUIET * 2;
  return (
    <svg
      data-private
      viewBox={`0 0 ${total} ${total}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={cn("block aspect-square w-full rounded-2xl bg-white", className)}
    >
      <path d={path.d} transform={`translate(${QUIET} ${QUIET})`} className="fill-[oklch(0.22_0.05_262)]" />
    </svg>
  );
}
