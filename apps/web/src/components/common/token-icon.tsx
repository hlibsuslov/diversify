import { useEffect, useState, type ComponentType } from "react";
import { NATIVE, type ChainKey } from "@diversify/shared";
import { cn } from "@/lib/utils";
import { fallbackIconLoader } from "./token-icon-fallback";

const PX = { xs: 16, sm: 20, md: 24, lg: 32, xl: 40 } as const;
export type TokenIconSize = keyof typeof PX;

/** The server proxies and caches logos, so the browser only ever talks to this origin. */
const serverIconUrl = (chain: ChainKey, asset: string) => `/api/tokens/${chain}/${asset === NATIVE ? "native" : encodeURIComponent(asset)}/icon`;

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
  /** Used for the symbol fallback and the initials. */
  symbol: string | null | undefined;
  size?: TokenIconSize;
  className?: string;
}

type Mark = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background" }>;

function IconImage({ src, symbol, px, className }: { src: string; symbol: string; px: number; className: string | undefined }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [Mark, setMark] = useState<Mark | null>(null);

  // Logo missing: try the bundled-on-demand mark for this symbol before giving up to initials.
  useEffect(() => {
    if (state !== "failed") return;
    const load = fallbackIconLoader(symbol);
    if (!load) return;
    let live = true;
    void load().then((m) => live && setMark(() => m.default));
    return () => {
      live = false;
    };
  }, [state, symbol]);

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted font-semibold text-muted-foreground select-none",
        className,
      )}
      style={{ width: px, height: px, fontSize: Math.max(8, Math.round(px * 0.4)) }}
      aria-hidden="true"
    >
      {Mark ? <Mark size={px} variant="branded" /> : symbol.slice(0, 2).toUpperCase()}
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
  return <IconImage key={src} src={src} symbol={symbol?.trim() || "?"} px={PX[size]} className={className} />;
}
