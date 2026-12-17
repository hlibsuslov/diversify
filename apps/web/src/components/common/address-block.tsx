import { ExternalLinkIcon } from "lucide-react";
import { explorerUrl, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/lib/i18n";
import { addressGroups } from "@/lib/address-check";
import { cn } from "@/lib/utils";
import { CopyButton } from "./copy-button";

/**
 * A whole address, never shortened, wrapped anywhere it has to. With `verify` it is set in groups of four with the first and last
 * groups emphasised, the way people compare an address with the one they expect; the groups are spaced by margins, so a copied
 * selection is still the bare address. Copy and the explorer sit beside it as icons.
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
  const groups = verify ? addressGroups(address) : [];
  // A "0x" prefix says nothing about which address it is: the first characters after it are the ones to compare.
  const lead = /^0x/i.test(address) ? 1 : 0;
  return (
    <div className={cn("flex min-w-0 items-start gap-1", className)}>
      <p data-private className="min-w-0 flex-1 py-1 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]">
        {groups.length > 2
          ? groups.map((g, i) => (
              <span
                key={i}
                className={cn("me-1.5 inline-block", i <= lead || i === groups.length - 1 ? "font-semibold text-foreground" : "text-foreground/70")}
              >
                {g}
              </span>
            ))
          : address}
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
