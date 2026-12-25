import { useState } from "react";
import { ChevronRightIcon, CircleDollarSignIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import {
  assetKindOf,
  CASH,
  CHAINS,
  commodityToken,
  OWNER_PICKED_STOCK_PROVIDERS,
  TRUSTED_RANK_MAX,
  WRAPPED_NATIVE,
  type ChainKey,
  type LiquidityAdvice,
  type Placement,
  type PlacementOption,
  type Token,
} from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { LIQUIDITY_DOT } from "@/components/common/liquidity-chip";
import { TokenIcon } from "@/components/common/token-icon";
import type { LiquidityView } from "@/hooks/use-liquidity";
import { useOnScreen } from "@/hooks/use-on-screen";
import { chainShortName } from "@/features/wallets/chain-names";
import { type Translate, useT } from "@/lib/i18n";
import { isStock, issuerName, PROVIDER_NAME } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { RowDetails } from "./row-details";
import { detailsId, expanderId, PinButton, RowMenu, SLIDER_ROWS, WeightInput, WeightShare, WeightSlider } from "./row-parts";
import { useRowPlacement } from "./row-placement";
import { type RowStatus, rowStatus } from "./row-status";
import { type BasketEditor, weightInputId } from "./use-basket-editor";
import { rowKey, type WeightRow } from "./weight-math";

interface RowProps {
  editor: BasketEditor;
  row: WeightRow;
  /** The row's index in the form. */
  i: number;
}

/** What the list does for a row: its details, the keyboard's way to the next weight, and the pickers the list keeps. */
export interface RowActions {
  open: boolean;
  onToggle: () => void;
  /** From this row's percent box to the one above (-1) or below (1). */
  onMove: (by: 1 | -1) => void;
  /** Open the token choice for this row on a chain: its own to replace the token, another to move the row there. */
  onChoose: (chain: ChainKey) => void;
  onAddAlternative: () => void;
  /** Put another option of the comparison in this row's place; the details stay open on it. */
  onUse: (option: PlacementOption) => void;
  /** The largest weight in the basket: what a long basket's bars are drawn against. */
  largest: number;
}

/** A thing to know about a row's token, the most serious first. `short` is said on the line, `text` in the details. */
export interface TokenFlag {
  short: string;
  text: string;
  tone: "warning" | "danger" | "muted";
}

/** What a row's token warns about: halted, off its issuer's list, the owner's own pick (ADR 0027), unranked, thin pools, held wrapped. */
export function tokenFlags(meta: Token | undefined, chain: ChainKey, address: string, t: Translate): TokenFlag[] {
  if (!meta) return [];
  const out: TokenFlag[] = [];
  const add = (tone: TokenFlag["tone"], short: string, text = short) => out.push({ tone, short, text });
  if (meta.stock?.halted) add("danger", t("status.halted"));
  if (meta.stock?.unlistedSince) add("warning", t("status.unlisted"), t("compare.unlisted"));
  if (meta.stock && (OWNER_PICKED_STOCK_PROVIDERS as readonly string[]).includes(meta.stock.provider)) add("warning", t("compare.ownerPicked"));
  // Test chains have no market-cap ranking, so nothing there counts as unranked.
  if (!CHAINS[chain].testnet && !isStock(meta) && meta.rank === null)
    add("warning", t("baskets.editor.notTop", { n: TRUSTED_RANK_MAX }), t("pickers.notTop", { n: TRUSTED_RANK_MAX }));
  if (isThinLiquidity(meta)) add("warning", t("pickers.thinLiquidity"));
  const wrapped = WRAPPED_NATIVE[chain];
  if (wrapped?.address === address.toLowerCase())
    add(
      "muted",
      t("baskets.editor.heldAs", { wrapped: wrapped.symbol }),
      t("baskets.dialog.heldAsWrapped", { coin: CHAINS[chain].nativeSymbol, wrapped: wrapped.symbol }),
    );
  return out;
}

/** What the token is, after its symbol: a crypto token's name; for a stock, fund or commodity token its kind and issuer. */
export function tokenKindLine(meta: Token, t: Translate): string {
  const kind = assetKindOf(meta);
  if (kind === "crypto") return meta.name;
  const issuer = meta.stock ? PROVIDER_NAME[meta.stock.provider] : issuerName(commodityToken(meta.chain, meta.address)?.issuer ?? null);
  return [t(`baskets.finder.kindOne.${kind}`), issuer].filter(Boolean).join(" · ");
}

/** Everything a row reads about its token: who it is, where, what the rules and the market say. One per row, shared with its details. */
export interface RowFacts {
  cash: boolean;
  name: string;
  chain: ChainKey;
  meta: Token | undefined;
  /** The chain comparison applies: a real token on a main network. */
  placed: boolean;
  placement: Placement | undefined;
  profile: LiquidityView | undefined;
  advice: LiquidityAdvice | undefined;
  /** The line of the One buy cell; null while it is on its way, undefined for a row with nothing to measure. */
  status: RowStatus | null | undefined;
  flags: TokenFlag[];
  /** Goes on the row's line: a row out of sight asks nothing. */
  anchor: (element: HTMLElement | null) => void;
}

function useRowFacts({ editor, row, i }: RowProps): RowFacts {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const seen = useOnScreen(anchor);
  const cash = row.token === CASH;
  const chain = editor.chainOf(row);
  const meta = cash ? undefined : editor.metaOf(row);
  const placed = !cash && row.token.length >= 20 && !CHAINS[chain].testnet;
  const asked = useRowPlacement({ chain, token: row.token, buyUsd: editor.buyUsdOf(row), deposit: editor.deposit }, placed && seen);
  // A dragged weight asks again at the new size: the last answer for this token stays on the line until the next one comes.
  const [last, setLast] = useState<{ key: string; data: Placement } | null>(null);
  const key = rowKey(row);
  if (asked.data && (last?.key !== key || last.data !== asked.data)) setLast({ key, data: asked.data });
  const placement = asked.data ?? (last?.key === key ? last.data : undefined);
  const lookedAt = editor.looked.some((l) => l.chain === chain && l.address === row.token);
  const profile = lookedAt ? editor.liquidity.profileOf(chain, row.token) : undefined;
  const advice = editor.advice.get(key);
  const waiting = placed && seen && !placement && asked.isPending;
  const status = !lookedAt
    ? undefined
    : waiting
      ? null
      : rowStatus({ chain, token: row.token, placement, profile, lookup: editor.liquidity.loading ? "loading" : "ready", advice }, t);
  return {
    cash,
    name: editor.nameOf(row, i),
    chain,
    meta,
    placed,
    placement,
    profile,
    advice,
    status,
    flags: tokenFlags(meta, chain, row.token, t),
    anchor: setAnchor,
  };
}

/** Under this width of the list a row is two lines, as on a phone; from it, one line. From `SLIDER` the line has room for the slider. */
const LINE = cn(
  "grid items-center gap-x-2 rounded-md px-2 transition-colors motion-reduce:transition-none",
  "min-h-[60px] grid-cols-[minmax(0,1fr)_78px_36px] grid-rows-[auto_auto] content-center gap-y-0.5 py-2",
  "@min-[560px]/ledger:h-[40px] @min-[560px]/ledger:min-h-0 @min-[560px]/ledger:grid-rows-1 @min-[560px]/ledger:gap-x-2.5 @min-[560px]/ledger:px-1.5 @min-[560px]/ledger:py-0",
  "@min-[560px]/ledger:grid-cols-[24px_minmax(0,1.25fr)_100px_minmax(0,1fr)_86px_32px_32px]",
);
const LINE_SLIDER = "@min-[720px]/ledger:grid-cols-[24px_minmax(0,1.5fr)_108px_minmax(0,1fr)_minmax(72px,150px)_86px_32px_32px]";
const LINE_SHARE = "@min-[720px]/ledger:grid-cols-[24px_minmax(0,1.5fr)_108px_minmax(0,1fr)_minmax(48px,110px)_86px_32px_32px]";
/** The same columns for the header over the rows. */
export const lineColumns = (long: boolean) => cn(LINE, long ? LINE_SHARE : LINE_SLIDER);
/** On two lines the weight and the pin span both. */
const BOTH_LINES = "@max-[559px]/ledger:row-span-2 @max-[559px]/ledger:row-start-1";
/** On two lines the expander (or, for a row without details, the menu) ends the first one, after the name. */
const NAME_END =
  "@max-[559px]/ledger:relative @max-[559px]/ledger:z-[1] @max-[559px]/ledger:col-start-1 @max-[559px]/ledger:row-start-1 @max-[559px]/ledger:justify-self-end";

/** What the row holds: the token with its kind, one flag and its fallbacks; the stablecoin share by name; "Choose token" until there is one. */
function RowAsset({ editor, row, facts, actions }: RowProps & { facts: RowFacts; actions: RowActions }) {
  const t = useT();
  const { cash, meta, name, chain, flags } = facts;
  if (cash)
    return (
      <span className="flex h-8 min-w-0 items-center gap-2 text-sm font-semibold">
        <CircleDollarSignIcon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{name}</span>
      </span>
    );
  if (!row.token)
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start border-dashed font-normal text-muted-foreground"
        aria-invalid={Boolean(editor.error) || undefined}
        onClick={() => actions.onChoose(chain)}
      >
        <PlusIcon data-icon="inline-start" />
        {t("baskets.dialog.chooseToken")}
      </Button>
    );
  const flag = flags[0];
  const fallbacks = (row.alternatives ?? []).length;
  const kind = meta ? tokenKindLine(meta, t) : null;
  // A token named as its symbol says nothing twice.
  const sub = kind === name ? null : kind;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="@container/asset flex h-8 w-full min-w-0 items-center gap-2 rounded-md text-left text-sm outline-none"
      title={[name, sub, flag?.short].filter(Boolean).join(" · ")}
      onClick={actions.onToggle}
    >
      <TokenIcon chain={chain} asset={row.token} symbol={meta?.symbol ?? ""} size="sm" />
      <span className="shrink-0 font-semibold @max-[559px]/ledger:shrink @max-[559px]/ledger:truncate">{name}</span>
      {(sub || flag) && (
        <span className="min-w-0 truncate text-[0.8125rem] text-muted-foreground @max-[559px]/ledger:hidden">
          {sub}
          {flag && (
            <>
              {sub && " · "}
              <span className={cn(flag.tone === "danger" && "text-danger", flag.tone === "warning" && "text-warning")}>{flag.short}</span>
            </>
          )}
        </span>
      )}
      {fallbacks > 0 && (
        <span className="flex h-[18px] shrink-0 items-center rounded-full border border-border px-1.5 text-[0.6875rem] whitespace-nowrap text-muted-foreground">
          <span className="@max-[230px]/asset:hidden">{t.plural("baskets.editor.fallbacks", fallbacks)}</span>
          <span className="@min-[231px]/asset:hidden">
            <span aria-hidden="true">+{fallbacks}</span>
            <span className="sr-only">{t.plural("baskets.editor.fallbacks", fallbacks)}</span>
          </span>
        </span>
      )}
    </button>
  );
}

/** Cut with an ellipsis only when it really doesn't fit: the spare pixel takes a width rounded down by a fraction. */
const SNUG = "truncate pr-px";

/** The chain as the engine's choice: text, never a control. `nameless`: on two lines a warning keeps the room for its words. */
function RowChain({ chain, nameless }: { chain: ChainKey; nameless: boolean }) {
  return (
    <span className="flex min-w-3.5 items-center gap-1.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground @max-[559px]/ledger:shrink-[100000] @min-[560px]/ledger:text-[0.8125rem]">
      <ChainIcon chain={chain} size={14} />
      <span className={cn(SNUG, nameless && "@max-[559px]/ledger:sr-only")}>{chainShortName(chain)}</span>
    </span>
  );
}

const TONE: Record<RowStatus["tone"], string> = { ok: "text-foreground", muted: "text-muted-foreground", warning: "text-warning", danger: "text-danger" };

/** The One buy cell: the row's one line about a buy, and a way into the details. */
function RowBuy({ facts, onToggle }: { facts: RowFacts; onToggle: () => void }) {
  const t = useT();
  const { status } = facts;
  if (status === undefined) return <span aria-hidden="true" />;
  if (status === null) return <Skeleton aria-hidden="true" className="h-4 w-24" />;
  return (
    <button
      type="button"
      tabIndex={-1}
      data-testid="row-status"
      data-tone={status.tone}
      aria-label={t("baskets.editor.statusName", { name: facts.name, status: status.label })}
      title={status.label}
      className={cn(
        "flex h-5 min-w-0 items-center gap-1.5 rounded-md text-left text-xs whitespace-nowrap outline-none @min-[560px]/ledger:h-7 @min-[560px]/ledger:text-[0.8125rem]",
        TONE[status.tone],
      )}
      onClick={onToggle}
    >
      {status.dot ? (
        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", LIQUIDITY_DOT[status.dot])} />
      ) : (
        <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
      )}
      <span className={SNUG}>
        {status.text}
        {status.detail && <span className={cn(status.tone === "ok" && "text-muted-foreground")}> · {status.detail}</span>}
      </span>
    </button>
  );
}

/** The weight on the line, for the pointer: a slider in a short basket, the share against the largest weight in a long one. */
function RowWeight({ editor, row, i, largest, label }: RowProps & { largest: number; label: string }) {
  const hidden = "hidden @min-[720px]/ledger:flex";
  if (editor.rows.length > SLIDER_ROWS) return <WeightShare bps={row.bps} largest={largest} className={hidden} />;
  return <WeightSlider label={label} bps={row.bps} onChange={(bps) => editor.setWeight(i, bps)} className={hidden} />;
}

/**
 * One row of the basket on one line: what it holds, the chain the engine chose, what a buy of it costs, the weight, the pin and the
 * menu; its details open under it. In a narrow list the line folds in two and the menu's actions are in the details.
 * `pos` is its place in the list as shown.
 */
export function BasketRow({ editor, row, i, pos, actions }: RowProps & { pos: number; actions: RowActions }) {
  const t = useT();
  const facts = useRowFacts({ editor, row, i });
  const { cash, name, chain, meta } = facts;
  const detailed = !cash && Boolean(row.token);
  const open = detailed && actions.open;
  const alerting = facts.status?.tone === "warning" || facts.status?.tone === "danger";
  const removeLabel = cash ? t("baskets.dialog.removeStable") : t("baskets.dialog.removeRow", { n: i + 1 });
  return (
    <li
      aria-label={name}
      data-pinned={row.pinned > 0 || undefined}
      data-open={open || undefined}
      className={cn("border-b border-border/60 last:border-b-0", open && "rounded-lg border-transparent bg-muted/45")}
      onMouseEnter={() => editor.setActive(pos)}
      onMouseLeave={() => editor.setActive(null)}
      onFocus={() => editor.setActive(pos)}
      onBlur={() => editor.setActive(null)}
    >
      <div
        ref={facts.anchor}
        className={cn(lineColumns(editor.rows.length > SLIDER_ROWS), "hover:bg-muted/70 focus-within:bg-muted/70", editor.active === pos && "bg-muted/70")}
      >
        {detailed ? (
          <Button
            id={expanderId(i)}
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={open}
            aria-controls={detailsId(i)}
            data-row-details-of={i}
            aria-label={t("baskets.editor.details", { name })}
            className={cn("text-muted-foreground", NAME_END)}
            onClick={actions.onToggle}
          >
            <ChevronRightIcon className={cn("size-4 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          </Button>
        ) : (
          <span aria-hidden="true" className="@max-[559px]/ledger:hidden" />
        )}
        <div className="min-w-0 @max-[559px]/ledger:col-start-1 @max-[559px]/ledger:row-start-1 @max-[559px]/ledger:pr-8">
          <RowAsset editor={editor} row={row} i={i} facts={facts} actions={actions} />
        </div>
        <div className="flex min-w-0 items-center gap-1.5 @max-[559px]/ledger:col-start-1 @max-[559px]/ledger:row-start-2 @min-[560px]/ledger:contents">
          {cash || !row.token ? <span aria-hidden="true" className="@max-[559px]/ledger:hidden" /> : <RowChain chain={chain} nameless={alerting} />}
          {cash ? (
            <span className="truncate text-xs text-muted-foreground @min-[560px]/ledger:text-[0.8125rem]">{t("baskets.byChain.cash")}</span>
          ) : (
            <RowBuy facts={facts} onToggle={actions.onToggle} />
          )}
        </div>
        <RowWeight
          editor={editor}
          row={row}
          i={i}
          largest={actions.largest}
          label={cash ? t("baskets.dialog.stableShare") : t("baskets.dialog.rowWeight", { n: i + 1 })}
        />
        <WeightInput
          id={weightInputId(i)}
          label={cash ? t("baskets.dialog.stablePercent") : t("baskets.dialog.rowWeightPercent", { n: i + 1 })}
          bps={row.bps}
          onCommit={(bps) => editor.setWeight(i, bps)}
          onMove={actions.onMove}
          className={cn("scroll-mt-24 scroll-mb-4 @max-[559px]/ledger:col-start-2 @max-[559px]/ledger:h-10", BOTH_LINES)}
        />
        <PinButton
          label={t("baskets.dialog.pin", { name })}
          pinned={row.pinned > 0}
          onClick={() => editor.togglePin(i)}
          className={cn("@max-[559px]/ledger:col-start-3 @max-[559px]/ledger:h-10 @max-[559px]/ledger:w-9", BOTH_LINES)}
        />
        <RowMenu
          label={t("baskets.dialog.rowActions", { name })}
          token={meta}
          chain={chain}
          removeLabel={removeLabel}
          canRemove={editor.rows.length > 1}
          onRemove={() => editor.remove(i)}
          alternatives={(row.alternatives ?? []).length}
          onAddAlternative={detailed ? actions.onAddAlternative : undefined}
          onReplace={detailed ? () => actions.onChoose(chain) : undefined}
          onChooseChain={cash || CHAINS[chain].testnet ? undefined : actions.onChoose}
          // On two lines the details carry the menu's actions; a row without details keeps its menu, where the expander would be.
          className={detailed ? "@max-[559px]/ledger:hidden" : NAME_END}
        />
      </div>
      {open && <RowDetails editor={editor} row={row} i={i} facts={facts} actions={actions} removeLabel={removeLabel} />}
    </li>
  );
}
