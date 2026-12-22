// Prototype: the pieces the three directions share.
import { CircleAlertIcon, CopyIcon, EllipsisVerticalIcon, PencilIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { CASH, CHAINS, type Basket } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useMenuAction } from "@/hooks/use-menu-action";
import { useT } from "@/lib/i18n";
import { formatPct, formatUsd } from "@/lib/format";
import { cn } from "@/lib/utils";
import { segmentColor } from "../weight-bar";
import type { AssetFact, BasketFacts } from "./facts";

export interface Actions {
  onEdit: (b: Basket) => void;
  onDelete: (b: Basket) => void;
  onDuplicate: (b: Basket) => void;
}

export const pct = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : 1 });
export const chainLabel = (c: keyof typeof CHAINS) => CHAINS[c].name.replace("BNB Smart Chain", "BNB Chain");

export function Mix({ assets, className }: { assets: AssetFact[]; className?: string }) {
  return (
    <div className={cn("flex h-2 w-full gap-px overflow-hidden rounded-md", className)} aria-hidden="true">
      {assets.map((a, i) => (
        <span key={`${a.chain}:${a.address}`} style={{ width: `${a.bps / 100}%`, background: segmentColor(i, assets.length) }} />
      ))}
    </div>
  );
}

export function AssetName({ a }: { a: AssetFact }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {a.address !== CASH && <TokenIcon chain={a.chain} asset={a.address} symbol={a.symbol} size="xs" />}
      <span className="truncate">{a.symbol}</span>
    </span>
  );
}

/** Chains of a basket, with their shares when there is more than one. */
export function Chains({ facts, shares = true }: { facts: BasketFacts; shares?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {facts.shares.map((s) => (
        <span key={s.chain} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <ChainIcon chain={s.chain} size={14} />
          {chainLabel(s.chain)}
          {shares && facts.shares.length > 1 && <span className="text-muted-foreground tabular-nums">{pct(s.bps)}</span>}
        </span>
      ))}
    </span>
  );
}

export const issueText = (a: AssetFact) =>
  a.issue === "halted"
    ? `${a.symbol} halted by issuer`
    : a.issue === "no_market"
      ? `${a.symbol}: no market at ${formatUsd(a.buyUsd)}`
      : `${a.symbol}: costly, ${formatPct(a.costPct ?? 0, { digits: 1 })}`;

/** The worst problem in one line, and how many more; nothing for a healthy basket. */
export function Problem({ facts, className }: { facts: BasketFacts; className?: string }) {
  const order = ["halted", "no_market", "costly"];
  const [worst, ...rest] = [...facts.problems].sort((a, b) => order.indexOf(a.issue!) - order.indexOf(b.issue!));
  if (!worst) return null;
  const bad = worst.issue !== "costly";
  const Icon = bad ? CircleAlertIcon : TriangleAlertIcon;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", bad ? "text-destructive" : "text-warning", className)}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="truncate">
        {issueText(worst)}
        {rest.length > 0 && ` · +${rest.length}`}
      </span>
    </span>
  );
}

export const usersText = (f: BasketFacts) => (f.users.length === 0 ? "No strategy" : f.users.map((s) => s.name).join(", "));

export function BasketActions({ basket, onEdit, onDelete, onDuplicate }: Actions & { basket: Basket }) {
  const t = useT();
  const { trigger, choose, afterClose } = useMenuAction();
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <Button variant="ghost" size="icon-sm" aria-label={t("baskets.card.edit", { name: basket.name })} onClick={() => onEdit(basket)}>
        <PencilIcon />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="icon-sm" aria-label={t("baskets.card.more", { name: basket.name })}>
            <EllipsisVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={afterClose}>
          <DropdownMenuItem onSelect={choose(() => onDuplicate(basket))}>
            <CopyIcon />
            {t("common.duplicate")}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={choose(() => onDelete(basket))}>
            <Trash2Icon />
            {t("common.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}
