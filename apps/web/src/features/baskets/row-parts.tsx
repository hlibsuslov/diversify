import { ArrowLeftRightIcon, EllipsisIcon, LockIcon, LockOpenIcon, NetworkIcon, PlusIcon, ScanSearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { Slider as SliderPrimitive } from "radix-ui";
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
import { ChainLabel } from "@/components/common/chain-icon";
import { MAINNET_KEYS } from "@/lib/chains";
import { ContractCheckItems } from "@/components/common/contract-check";
import { normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { fallbackOptions, PROVIDER_NAME } from "@/lib/stocks";
import { isCheckable } from "@/lib/token-check";
import { useRepresentations } from "@/hooks/use-tokens";
import { cn } from "@/lib/utils";
import { InlineAlert } from "@/components/ui/alert";
import { adviceText } from "./basket-liquidity";
import { clampBps } from "./weight-math";

/** Up to this many rows the line carries a slider; a longer basket shows a bar of the share and keeps the slider in the details. */
export const SLIDER_ROWS = 12;
/** The id of a row's expander and of its details, by the row's index in the form. */
export const expanderId = (i: number) => `b-x-${i}`;
export const detailsId = (i: number) => `b-d-${i}`;

/**
 * Percent box that commits on blur or Enter, so typing "12." does not jump around. An empty box is a row at 0%. A comma works as
 * the decimal mark; more than two decimals round to the nearest 0.01% (weights are whole basis points). With `onMove`, the arrows
 * commit and go to the box above or below, and Enter goes down. Escape puts the saved value back (the list listens for it,
 * `data-weight`). A box at 0% is outlined in warning: the row needs a share.
 */
export function WeightInput({
  id,
  label,
  bps,
  onCommit,
  onMove,
  className,
}: {
  id?: string;
  label: string;
  bps: number;
  onCommit: (bps: number) => void;
  onMove?: (by: 1 | -1) => void;
  className?: string;
}) {
  const shown = bps === 0 ? "" : String(bps / 100);
  return (
    <InputGroup size="sm" className={cn("w-full min-w-0 shrink-0", bps === 0 && "border-warning", className)}>
      <InputGroupInput
        id={id}
        aria-label={label}
        inputMode="decimal"
        data-weight=""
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
        onKeyDown={(e) => {
          const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" || e.key === "Enter" ? 1 : null;
          if (by === null) return;
          if (e.key !== "Enter") e.preventDefault();
          // Commit first: the weights it changes are drawn before the focus moves on.
          e.currentTarget.blur();
          onMove?.(by);
        }}
        className="text-right font-medium tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText className="font-normal">%</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

/**
 * A row's weight as a slider. On the row's line it is for the pointer only (`inTabOrder` false): the percent box beside it is the
 * keyboard's way, so a row costs one tab stop for its weight, not two. It stays a labelled slider for a screen reader.
 */
export function WeightSlider({
  label,
  bps,
  onChange,
  inTabOrder = false,
  className,
}: {
  label: string;
  bps: number;
  onChange: (bps: number) => void;
  inTabOrder?: boolean;
  className?: string;
}) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      min={0}
      max={100}
      step={0.5}
      value={[bps / 100]}
      onValueChange={([v]) => onChange((v ?? 0) * 100)}
      className={cn("relative flex h-control-dense w-full touch-none items-center select-none", className)}
    >
      <SliderPrimitive.Track data-slot="slider-track" className="relative h-1 w-full grow overflow-hidden rounded-full bg-muted-foreground/20">
        <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        aria-label={label}
        {...(!inTabOrder && { tabIndex: -1 })}
        className="relative block size-3.5 shrink-0 rounded-full border-2 border-primary bg-popover select-none after:absolute after:-inset-2 focus-visible:bg-primary focus-visible:outline-hidden"
      />
    </SliderPrimitive.Root>
  );
}

/** In a long basket the line shows the weight as a bar against the largest one: decoration beside the number. */
export function WeightShare({ bps, largest, className }: { bps: number; largest: number; className?: string }) {
  const share = largest > 0 ? (bps / largest) * 100 : 0;
  return (
    <span aria-hidden="true" className={cn("flex h-control-dense items-center", className)}>
      <span className="h-1.5 min-w-[3px] rounded-full bg-primary/55" style={{ width: `${share}%` }} />
    </span>
  );
}

/** Pinned rows keep their share when other weights change; setting a weight pins it, this button frees it again. */
export function PinButton({ label, pinned, onClick, className }: { label: string; pinned: boolean; onClick: () => void; className?: string }) {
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
          className={cn(pinned ? "text-foreground" : "text-muted-foreground/60", className)}
        >
          {pinned ? <LockIcon /> : <LockOpenIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{pinned ? t("baskets.dialog.pinnedTip") : t("baskets.dialog.freeTip")}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The rest of a row's actions: another token in its place, an alternative, the contract's checks, a token on another network,
 * removing the row. `onReplace`, `onAddAlternative` and `onChooseChain` are given for rows that can do it.
 */
export function RowMenu({
  label,
  token,
  chain,
  removeLabel,
  canRemove,
  onRemove,
  alternatives,
  onAddAlternative,
  onReplace,
  onChooseChain,
  className,
}: {
  label: string;
  token?: Token | undefined;
  chain: ChainKey;
  removeLabel: string;
  canRemove: boolean;
  onRemove: () => void;
  /** How many alternatives the row lists; with `onAddAlternative`, the menu offers one more until the limit. */
  alternatives: number;
  onAddAlternative?: (() => void) | undefined;
  onReplace?: (() => void) | undefined;
  /** Starts a fresh token choice on that network. */
  onChooseChain?: ((chain: ChainKey) => void) | undefined;
  className?: string;
}) {
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className={cn("text-muted-foreground", className)}>
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {onReplace && (
          <DropdownMenuItem onSelect={onReplace}>
            <ArrowLeftRightIcon />
            {t("baskets.editor.replace")}
          </DropdownMenuItem>
        )}
        {onAddAlternative && (
          <DropdownMenuItem disabled={alternatives >= MAX_ALTERNATIVES} onSelect={onAddAlternative}>
            <PlusIcon />
            {alternatives >= MAX_ALTERNATIVES ? t("baskets.dialog.alternativesFull", { max: MAX_ALTERNATIVES }) : t("baskets.dialog.addAlternative")}
          </DropdownMenuItem>
        )}
        {token && isCheckable(token.chain) && <CheckContractSub token={token} />}
        {onChooseChain && <OtherNetworkSub chain={chain} onChoose={onChooseChain} />}
        {(onReplace || onAddAlternative || onChooseChain || (token && isCheckable(token.chain))) && <DropdownMenuSeparator />}
        <DropdownMenuItem variant="destructive" disabled={!canRemove} onSelect={onRemove}>
          <Trash2Icon />
          {removeLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CheckContractSub({ token }: { token: Token }) {
  const t = useT();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ScanSearchIcon />
        {t("tokens.check.title")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-52">
        <ContractCheckItems token={token} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The other main networks: choosing one opens the token choice there, and the row keeps its token until one is picked. */
function OtherNetworkSub({ chain, onChoose }: { chain: ChainKey; onChoose: (chain: ChainKey) => void }) {
  const t = useT();
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <NetworkIcon />
        {t("baskets.editor.otherNetwork")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {MAINNET_KEYS.filter((key) => key !== chain).map((key) => (
          <DropdownMenuItem key={key} onSelect={() => onChoose(key)}>
            <ChainLabel chain={key} short />
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The same actions as buttons, for the row's details: on a phone the line has no menu. */
export function CheckContractButton({ token }: { token: Token }) {
  const t = useT();
  if (!isCheckable(token.chain)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          <ScanSearchIcon data-icon="inline-start" />
          {t("tokens.check.title")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <ContractCheckItems token={token} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function OtherNetworkButton({ chain, onChoose, className }: { chain: ChainKey; onChoose: (chain: ChainKey) => void; className?: string }) {
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className={className}>
          <NetworkIcon data-icon="inline-start" />
          {t("baskets.editor.otherNetwork")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {MAINNET_KEYS.filter((key) => key !== chain).map((key) => (
          <DropdownMenuItem key={key} onSelect={() => onChoose(key)}>
            <ChainLabel chain={key} short />
          </DropdownMenuItem>
        ))}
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

function useIssuerOptions(chain: ChainKey, token: Token | undefined, listed: readonly string[], full: boolean) {
  const ticker = token?.stock?.ticker?.toUpperCase() ?? "";
  const groups = useRepresentations(ticker, { enabled: Boolean(ticker) && !full });
  if (!ticker || full) return [];
  return fallbackOptions(groups.data?.find((g) => g.underlying.toUpperCase() === ticker)?.representations ?? [], chain, listed);
}

/**
 * The same share from other issuers on the basket's chain (xStocks, Ondo, bStocks; never Backpack, which the owner picks), one click each to add as the row's fallback: bought
 * only while the row's own token can't be (no route, a thin pool, a closed venue). Halted tokens and tokens the basket lists are left
 * out; at most two are offered, tradable ones, then the deepest pool, first.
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
    <InlineAlert variant={advice.code === "above_limit" ? "warning" : "info"} className="min-h-0 py-1 text-xs">
      <span className="text-muted-foreground">{adviceText(advice, t, issuers)}</span>
    </InlineAlert>
  );
}
