import { ExternalLinkIcon } from "lucide-react";
import { explorerUrl, type ChainKey } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { shortMiddle } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { CopyButton } from "./copy-button";

interface AddressProps {
  value: string;
  chain: ChainKey;
  kind?: "address" | "tx" | "token";
  head?: number;
  tail?: number;
  copy?: boolean;
  link?: boolean;
  className?: string;
}

const KIND_LABEL = {
  address: { copy: "explorer.copyAddress", open: "explorer.openAddress" },
  tx: { copy: "explorer.copyTx", open: "explorer.openTx" },
  token: { copy: "explorer.copyToken", open: "explorer.openToken" },
} as const satisfies Record<string, { copy: MessageKey; open: MessageKey }>;

/** Monospace identifier, truncated in the middle, with copy and explorer link. */
export function Address({ value, chain, kind = "address", head = 6, tail = 4, copy = true, link = true, className }: AddressProps) {
  const t = useT();
  const label = KIND_LABEL[kind];
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-0.5", className)}>
      <span className="truncate font-mono text-xs" title={value}>
        {shortMiddle(value, head, tail)}
      </span>
      {copy && <CopyButton value={value} label={t(label.copy)} />}
      {link && chain !== "mock" && (
        <Button asChild variant="ghost" size="icon-xs">
          <a href={explorerUrl(chain, kind, value)} target="_blank" rel="noreferrer noopener" aria-label={t(label.open)}>
            <ExternalLinkIcon />
          </a>
        </Button>
      )}
    </span>
  );
}
