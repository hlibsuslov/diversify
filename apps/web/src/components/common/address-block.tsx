import { ExternalLinkIcon } from "lucide-react";
import { explorerUrl, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CopyButton } from "./copy-button";

/** How many characters at each end of an address carry the emphasis people check first. */
const ENDS = 6;

/**
 * A whole address, never shortened, wrapped anywhere it has to. With `verify` its first and last characters stand out, the way
 * people compare an address with the one they expect; the middle stays readable. Copy and the explorer sit beside it as icons.
 */
export function AddressBlock({
  address,
  chain,
  verify = false,
  actions = true,
  className,
}: {
  address: string;
  chain: ChainKey;
  verify?: boolean;
  actions?: boolean;
  className?: string;
}) {
  const t = useT();
  const split = verify && address.length > ENDS * 2;
  return (
    <div className={cn("flex min-w-0 items-start gap-1", className)}>
      <p data-private className="min-w-0 flex-1 py-1 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]">
        {split ? (
          <>
            <span className="font-semibold text-foreground">{address.slice(0, ENDS)}</span>
            <span className="text-muted-foreground">{address.slice(ENDS, -ENDS)}</span>
            <span className="font-semibold text-foreground">{address.slice(-ENDS)}</span>
          </>
        ) : (
          address
        )}
      </p>
      {actions && (
        <span className="flex shrink-0 items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <CopyButton value={address} label={t("explorer.copyAddress")} className="size-8" />
              </span>
            </TooltipTrigger>
            <TooltipContent>{t("explorer.copyAddress")}</TooltipContent>
          </Tooltip>
          {chain !== "mock" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild variant="ghost" size="icon-sm">
                  <a href={explorerUrl(chain, "address", address)} target="_blank" rel="noreferrer noopener" aria-label={t("explorer.openAddress")}>
                    <ExternalLinkIcon />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("explorer.openAddress")}</TooltipContent>
            </Tooltip>
          )}
        </span>
      )}
    </div>
  );
}
