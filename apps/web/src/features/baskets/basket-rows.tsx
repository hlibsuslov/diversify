import type { ReactNode } from "react";
import { EllipsisIcon, LockIcon, LockOpenIcon, PlusIcon, ScanSearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { MAX_ALTERNATIVES, type ChainKey, type LiquidityAdvice, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContractCheckItems } from "@/components/common/contract-check";
import { normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { isCheckable } from "@/lib/token-check";
import { useRepresentations } from "@/hooks/use-tokens";
import { cn } from "@/lib/utils";
import { InlineAlert } from "@/components/ui/alert";
import { adviceText } from "./basket-liquidity";
import { clampBps } from "./weight-math";

/**
 * Percent box that commits on blur or Enter, so typing "12." does not jump around. An empty box is a row at 0%. A comma works as
 * the decimal mark; more than two decimals round to the nearest 0.01% (weights are whole basis points).
 */
export function WeightInput({ id, label, bps, onCommit }: { id?: string; label: string; bps: number; onCommit: (bps: number) => void }) {
  const shown = bps === 0 ? "" : String(bps / 100);
  return (
    <InputGroup className="w-20 shrink-0 sm:w-[5.5rem]">
      <InputGroupInput
        id={id}
        aria-label={label}
        inputMode="decimal"
        key={bps}
        defaultValue={shown}
        placeholder="0"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const text = normalizeDecimal(e.currentTarget.value);
          const v = text === "" ? 0 : Number(text);
          if (Number.isFinite(v) && v >= 0 && clampBps(v * 100) !== bps) onCommit(v * 100);
          // Nothing changed, or the text was not a number: show the row's weight again.
          else e.currentTarget.value = shown;
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="text-right tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>%</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** Pinned rows keep their share when other weights change; setting a weight pins it, this button frees it again. */
export function PinButton({ label, pinned, onClick }: { label: string; pinned: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={pinned}
          onClick={onClick}
          className={cn(pinned ? "text-foreground" : "text-muted-foreground/60")}
        >
          {pinned ? <LockIcon /> : <LockOpenIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{pinned ? t("baskets.dialog.pinnedTip") : t("baskets.dialog.freeTip")}</TooltipContent>
    </Tooltip>
  );
}

/** The rest of a row's actions: add an alternative, check the contract, remove the row. */
export function RowMenu({
  label,
  token,
  removeLabel,
  canRemove,
  onRemove,
  alternatives,
  onAddAlternative,
}: {
  label: string;
  token?: Token;
  removeLabel: string;
  canRemove: boolean;
  onRemove: () => void;
  /** How many alternatives the row lists; with `onAddAlternative`, the menu offers one more until the limit. */
  alternatives: number;
  onAddAlternative?: () => void;
}) {
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className="text-muted-foreground">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {onAddAlternative && (
          <>
            <DropdownMenuItem disabled={alternatives >= MAX_ALTERNATIVES} onSelect={onAddAlternative}>
              <PlusIcon />
              {alternatives >= MAX_ALTERNATIVES ? t("baskets.dialog.alternativesFull", { max: MAX_ALTERNATIVES }) : t("baskets.dialog.addAlternative")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {token && isCheckable(token.chain) && (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ScanSearchIcon />
                {t("tokens.check.title")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-52">
                <ContractCheckItems token={token} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem variant="destructive" disabled={!canRemove} onSelect={onRemove}>
          <Trash2Icon />
          {removeLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The alternatives of one basket item (a logical basket): other tokens for the same thing, chosen by the owner, each shown with
 * its issuer (or, for a crypto token, its address) so clones can be told apart. They are bought only while the item's own token
 * can't be, and what they hold counts toward the item's weight. New ones are added from the row's menu.
 */
export function Alternatives({
  alternatives,
  tokens,
  itemName,
  onRemove,
}: {
  alternatives: readonly string[];
  tokens: ReadonlyMap<string, Token>;
  itemName: string;
  onRemove: (token: string) => void;
}) {
  const t = useT();
  if (alternatives.length === 0) return null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0">
      <legend className="sr-only">{t("baskets.dialog.alternativesFor", { name: itemName })}</legend>
      {alternatives.map((address) => {
        const meta = tokens.get(address.toLowerCase());
        const name = meta?.symbol ?? shortMiddle(address);
        const issuer = meta?.stock ? PROVIDER_NAME[meta.stock.provider] : shortMiddle(address);
        return (
          <Badge key={address} variant="outline" className="gap-1 pr-0.5" title={t("baskets.dialog.alternativesHint")}>
            <span className="font-medium">{name}</span>
            <span className="text-muted-foreground">· {issuer}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5 text-muted-foreground"
              aria-label={t("baskets.dialog.removeAlternative", { name })}
              onClick={() => onRemove(address)}
            >
              <XIcon />
            </Button>
          </Badge>
        );
      })}
    </fieldset>
  );
}

/** The same share from other issuers on the basket's chain, not listed yet: at most two, deepest pool first. */
function useIssuerOptions(chain: ChainKey, token: Token | undefined, listed: readonly string[], full: boolean) {
  const ticker = token?.stock?.ticker?.toUpperCase() ?? "";
  const groups = useRepresentations(ticker, { enabled: Boolean(ticker) && !full });
  if (!ticker || full) return [];
  const taken = new Set(listed.map((a) => a.toLowerCase()));
  return (groups.data?.find((g) => g.underlying.toUpperCase() === ticker)?.representations ?? [])
    .filter((r) => r.chain === chain && !r.halted && !taken.has(r.address.toLowerCase()))
    .sort((a, b) => (b.liquidityUsd ?? -1) - (a.liquidityUsd ?? -1))
    .slice(0, 2);
}

/**
 * The same share from other issuers on the basket's chain (xStocks, Ondo, bStocks), one click each to add as the row's fallback: bought
 * only while the row's own token can't be (no route, a thin pool, a closed venue). Halted tokens and tokens the basket lists are left
 * out; at most two are offered, deepest pool first.
 */
export function IssuerFallbacks({
  chain,
  token,
  itemName,
  listed,
  full,
  onAdd,
}: {
  chain: ChainKey;
  token: Token;
  itemName: string;
  /** Every token the basket lists, as items or alternatives. */
  listed: readonly string[];
  /** The row holds as many alternatives as it may. */
  full: boolean;
  onAdd: (token: string) => void;
}) {
  const t = useT();
  const options = useIssuerOptions(chain, token, listed, full);
  if (options.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {options.map((r) => {
        const issuer = PROVIDER_NAME[r.provider as keyof typeof PROVIDER_NAME] ?? r.provider;
        return (
          <Button
            key={r.address}
            type="button"
            variant="outline"
            size="xs"
            className="border-dashed"
            title={t("baskets.dialog.fallbackHint", { name: itemName, issuer })}
            aria-label={t("baskets.dialog.addFallback", { symbol: r.symbol, issuer, name: itemName })}
            onClick={() => onAdd(r.address)}
          >
            <PlusIcon data-icon="inline-start" />
            {r.symbol}
            <span className="text-muted-foreground">· {issuer}</span>
          </Button>
        );
      })}
    </span>
  );
}

/**
 * The one line a row may carry about its liquidity at the typed batch. "Add another issuer" only when the row has other issuers
 * to add (the buttons right under it); a weight is never changed from here.
 */
export function LiquidityAdviceLine({
  advice,
  chain,
  token,
  listed,
  full,
}: {
  advice: LiquidityAdvice;
  chain: ChainKey;
  token: Token | undefined;
  listed: readonly string[];
  full: boolean;
}) {
  const t = useT();
  const issuers = useIssuerOptions(chain, token, listed, full).length > 0;
  return (
    <InlineAlert variant={advice.code === "above_limit" ? "warning" : "info"} className="min-h-0 basis-full py-1 text-xs">
      <span className="text-muted-foreground">{adviceText(advice, t, issuers)}</span>
    </InlineAlert>
  );
}

/**
 * One basket row on one line: what it holds, a slider, the exact percent, the pin and a menu. The percent column keeps one width,
 * so the numbers line up down a long basket. On a phone the slider moves to its own line under the rest.
 */
export function WeightRowLayout({
  lead,
  slider,
  input,
  pin,
  menu,
  notes,
}: Record<"lead" | "slider" | "input" | "pin" | "menu", ReactNode> & { notes?: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-1.5 gap-y-2 sm:grid-cols-[15rem_minmax(0,1fr)_auto_auto_auto] sm:gap-x-2">
      <div className="min-w-0 sm:row-start-1">{lead}</div>
      <div className="col-span-4 row-start-2 px-1 sm:col-span-1 sm:col-start-2 sm:row-start-1">{slider}</div>
      <div className="sm:col-start-3 sm:row-start-1">{input}</div>
      <div className="sm:col-start-4 sm:row-start-1">{pin}</div>
      <div className="sm:col-start-5 sm:row-start-1">{menu}</div>
      {notes && <div className="col-span-4 -mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-5 sm:pl-4">{notes}</div>}
    </div>
  );
}
