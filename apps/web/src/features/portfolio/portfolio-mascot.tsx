import { useRef } from "react";
import { PageMascot } from "@/components/common/page-mascot";
import { usePrivacy } from "@/lib/privacy";
import { portfolioScene } from "./portfolio-scene";

/** Small, in the middle of the page's first line: between the strategy that is chosen and the kind of trades. The figures have the page to themselves. */
export function PortfolioMascot({ scope, empty, loading }: { scope: string; empty: boolean; loading: boolean }) {
  const [hidden] = usePrivacy();
  // The figures of the last choice stay until those of the next are there: it looks at what has come.
  const shown = useRef(scope);
  if (!loading) shown.current = scope;

  return (
    <PageMascot
      part={portfolioScene({ scope: shown.current, empty, hidden })}
      className="absolute top-1/2 left-1/2 size-16 -translate-x-1/2 -translate-y-1/2"
    />
  );
}
