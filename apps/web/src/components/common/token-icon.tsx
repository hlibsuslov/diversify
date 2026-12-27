import { useEffect, useState, type ComponentType } from "react";
import type { ChainKey } from "@diversify/shared";
import { cn } from "@/lib/utils";
import { fallbackIconLoader } from "./token-icon-fallback";
import { iconInitials, markSymbol, serverIconUrl } from "./token-icon-model";

const PX = { xs: 16, sm: 20, md: 24, lg: 32, xl: 40 } as const;
export type TokenIconSize = keyof typeof PX;

let resolveUrl = serverIconUrl;

/** Dev mock only: serve icons without a network so the mock never reaches a real backend. */
export function setTokenIconResolver(fn: (chain: ChainKey, asset: string) => string) {
  resolveUrl = fn;
}

export const tokenIconUrl = (chain: ChainKey, asset: string) => resolveUrl(chain, asset);

interface TokenIconProps {
  chain: ChainKey;
  /** Token address / mint, or "native". */
  asset: string;
  /** Used for the placeholder's initials, and for a chain's coin also its bundled mark. */
  symbol: string | null | undefined;
  size?: TokenIconSize;
  className?: string;
}

type Mark = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background" }>;

function IconImage({
  src,
  initials,
  markOf,
  px,
  className,
}: {
  src: string;
  initials: string;
  markOf: string | null;
  px: number;
  className: string | undefined;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [Mark, setMark] = useState<Mark | null>(null);

  // The server's icon did not come (it is unreachable): a chain's coin falls back to its bundled-on-demand mark, the rest to initials.
  useEffect(() => {
    if (state !== "failed") return;
    const load = fallbackIconLoader(markOf);
    if (!load) return;
    let live = true;
    void load().then((m) => live && setMark(() => m.default));
    return () => {
      live = false;
    };
  }, [state, markOf]);

  return (
    <span
      data-slot="token-icon"
      data-icon-kind={Mark ? "mark" : state === "ready" ? "image" : "initials"}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-semibold text-muted-foreground select-none",
        className,
      )}
      style={{ width: px, height: px, fontSize: Math.max(8, Math.round(px * 0.4)) }}
      aria-hidden="true"
    >
      {Mark ? <Mark size={px} variant="branded" /> : initials}
      {state !== "failed" && (
        <img
          src={src}
          alt=""
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setState("ready")}
          onError={() => setState("failed")}
          className={cn("absolute inset-0 size-full rounded-full bg-card object-cover transition-opacity", state === "ready" ? "opacity-100" : "opacity-0")}
        />
      )}
    </span>
  );
}

/** Fixed-size token logo with a neutral initials circle behind it, so rows never shift while images load. */
export function TokenIcon({ chain, asset, symbol, size = "md", className }: TokenIconProps) {
  const src = tokenIconUrl(chain, asset);
  return <IconImage key={src} src={src} initials={iconInitials(symbol)} markOf={markSymbol(asset, symbol)} px={PX[size]} className={className} />;
}
