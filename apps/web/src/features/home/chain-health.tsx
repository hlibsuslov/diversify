import { CHAINS, errorCodeOf, UNKNOWN_ERROR_CODE, type ChainStatus } from "@diversify/shared";
import { errorCodeText } from "@/features/help/error-code-text";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChainIcon } from "@/components/common/chain-icon";
import { formatInt, timeAgo } from "@/lib/format";
import { useLocale, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { cn } from "@/lib/utils";

/** A quiet line of networks with a status dot each. A red dot is the only thing that should draw the eye. */
export function ChainHealth({ chains }: { chains: ChainStatus[] }) {
  const t = useT();
  const { locale } = useLocale();
  // A node's failure in plain words; one no rule knows keeps its own text.
  const plain = (c: ChainStatus) => {
    const code = c.lastErrorCode ?? errorCodeOf(c.lastError);
    return code && code !== UNKNOWN_ERROR_CODE ? errorCodeText(code, locale).title : serverText(c.lastError);
  };
  const active = chains.filter((c) => c.enabled && c.kind !== "mock");
  if (active.length === 0) return null;
  return (
    <ul className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-muted-foreground" aria-label={t("home.health.label")}>
      {active.map((c) => {
        const state = c.healthy ? t("home.health.connected") : t("home.health.unreachable");
        return (
          <li key={c.key}>
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  className="inline-flex items-center gap-2 rounded-xl px-3 py-2 outline-none hover:bg-muted focus-visible:bg-foreground/10"
                  aria-label={t("home.health.state", { name: c.name, state })}
                >
                  <span className="relative flex size-5">
                    <ChainIcon chain={c.key} size={20} />
                    <span
                      aria-hidden="true"
                      className={cn("absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background", c.healthy ? "bg-success" : "bg-danger")}
                    />
                  </span>
                  <span className={cn(!c.healthy && "font-medium text-danger")}>{c.name.replace("BNB Smart Chain", "BNB Chain")}</span>
                  {!c.healthy && <span className="text-xs text-danger">{state}</span>}
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-64 text-left leading-snug">
                <span className="block font-medium">{t("home.health.state", { name: c.name, state })}</span>
                {c.head && (
                  <span className="block text-xs opacity-80">
                    {t(CHAINS[c.key].kind === "solana" ? "home.health.slot" : "home.health.block", { n: formatInt(Number(c.head)) })}
                    {c.lastCheckedAt ? ` · ${timeAgo(c.lastCheckedAt)}` : ""}
                  </span>
                )}
                {c.lastError && !c.healthy && <span className="block text-xs opacity-80">{plain(c)}</span>}
              </TooltipContent>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}
