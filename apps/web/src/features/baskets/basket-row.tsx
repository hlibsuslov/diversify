import { CircleDollarSignIcon } from "lucide-react";
import { CASH, CHAINS, MAX_ALTERNATIVES, TRUSTED_RANK_MAX, WRAPPED_NATIVE, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { LiquidityChip } from "@/components/common/liquidity-chip";
import { StockBadges } from "@/components/common/stock-badges";
import { TokenPicker } from "@/components/common/token-picker";
import { BuyContext } from "@/hooks/buy-context";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { Alternatives, IssuerFallbacks, LiquidityAdviceLine, PinButton, RowChainField, RowMenu, WeightInput, WeightRowLayout } from "./row-parts";
import { RowPlacement } from "./row-placement";
import { type BasketEditor, weightInputId } from "./use-basket-editor";
import { allocationColor } from "./weight-bar";
import { listedOn, rowKey, type WeightRow } from "./weight-math";

interface RowProps {
  editor: BasketEditor;
  row: WeightRow;
  /** The row's index in the form. */
  i: number;
}

/** What a token's row warns about: a stock's badges, a token outside the ranking, thin liquidity, a coin held wrapped. Null for none. */
function flagsOf(meta: Token | undefined, chain: ChainKey, address: string) {
  if (!meta) return null;
  const wrapped = WRAPPED_NATIVE[chain];
  const heldAs = wrapped?.address === address.toLowerCase() ? wrapped : undefined;
  // Test chains have no market-cap ranking, so nothing there counts as unranked.
  const unranked = !CHAINS[chain].testnet && !isStock(meta) && meta.rank === null;
  return isStock(meta) || unranked || isThinLiquidity(meta) || heldAs ? { meta, chain, unranked, heldAs } : null;
}

function RowFlags({ meta, chain, unranked, heldAs }: NonNullable<ReturnType<typeof flagsOf>>) {
  const t = useT();
  return (
    <>
      {isStock(meta) && <StockBadges token={meta} />}
      {unranked && <Badge variant="warning">{t("pickers.notTop", { n: TRUSTED_RANK_MAX })}</Badge>}
      {isThinLiquidity(meta) && <span className="text-xs text-warning">{t("pickers.thinLiquidity")}</span>}
      {heldAs && (
        <span className="text-xs text-muted-foreground">{t("baskets.dialog.heldAsWrapped", { coin: CHAINS[chain].nativeSymbol, wrapped: heldAs.symbol })}</span>
      )}
    </>
  );
}

/** The line under a row: where it is bought, its liquidity, its flags, the advice, its alternatives and the issuers to add. Null when empty. */
function rowNotes({ editor, row, i }: RowProps) {
  const cash = row.token === CASH;
  const meta = cash ? undefined : editor.metaOf(row);
  const name = editor.nameOf(row, i);
  const chain = editor.chainOf(row);
  const alternatives = row.alternatives ?? [];
  const lookedAt = editor.looked.some((l) => l.chain === chain && l.address === row.token);
  const tip = editor.advice.get(rowKey(row));
  const placed = !cash && row.token.length >= 20 && !CHAINS[chain].testnet;
  const flags = flagsOf(meta, chain, row.token);
  if (!(placed || lookedAt || flags || alternatives.length > 0)) return null;
  const listed = listedOn(editor.rows, row.chain);
  const full = alternatives.length >= MAX_ALTERNATIVES;
  return (
    <>
      {row.token.length >= 20 && (
        <RowPlacement
          named={editor.multi}
          compared={placed}
          home={editor.form.chain}
          chain={chain}
          token={row.token}
          buyUsd={editor.buyUsdOf(row)}
          deposit={editor.deposit}
          onUse={(o) => editor.pick(i, { chain: o.chain, address: o.address })}
        />
      )}
      {lookedAt && <LiquidityChip profile={editor.liquidity.profileOf(chain, row.token)} loading={editor.liquidity.loading} />}
      {flags && <RowFlags {...flags} />}
      {tip && <LiquidityAdviceLine advice={tip} chain={chain} token={meta} listed={listed} full={full} />}
      <Alternatives
        alternatives={alternatives}
        tokens={new Map(editor.lookups.tokens.filter((k) => k.chain === chain).map((k) => [k.address.toLowerCase(), k]))}
        itemName={name}
        onRemove={(token) => editor.removeAlternative(i, token)}
      />
      {meta && isStock(meta) && (
        <IssuerFallbacks chain={chain} token={meta} itemName={name} listed={listed} full={full} onAdd={(token) => editor.addAlternative(i, token)} />
      )}
    </>
  );
}

/** What the row holds: the stablecoin share by name, a token through its picker. */
function RowLead({ editor, row, i, pos }: RowProps & { pos: number }) {
  const t = useT();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full max-sm:size-2" style={{ background: allocationColor(pos) }} />
      {row.token === CASH ? (
        <span className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium">
          <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate">{t("baskets.bar.stablecoins")}</span>
        </span>
      ) : (
        <div className="min-w-0 flex-1">
          <BuyContext value={{ ...editor.buySize, buyUsd: editor.buyUsdOf(row) }}>
            <TokenPicker
              chain={editor.chainOf(row)}
              value={row.token || null}
              onChange={(token) => editor.pick(i, { chain: editor.chainOf(row), address: token })}
              onPickRef={(token) => editor.pick(i, token)}
              className="h-9 bg-transparent max-sm:px-2 max-sm:text-xs max-sm:[&_[data-slot=token-name]]:hidden"
              invalid={Boolean(editor.error) && !row.token}
              placeholder={t("baskets.dialog.chooseToken")}
              wrappedCoin
            />
          </BuyContext>
        </div>
      )}
    </div>
  );
}

/**
 * One row of the basket: what it holds, its chain, the weight, the pin and the menu, with its notes line under them.
 * `pos` is its place in the list as shown; `onChooseChain` and `onAddAlternative` open the pickers the list keeps.
 */
export function BasketRow({
  editor,
  row,
  i,
  pos,
  onChooseChain,
  onAddAlternative,
}: RowProps & { pos: number; onChooseChain: (chain: ChainKey) => void; onAddAlternative: () => void }) {
  const t = useT();
  const cash = row.token === CASH;
  const name = editor.nameOf(row, i);
  const chain = editor.chainOf(row);
  return (
    <li
      data-pinned={row.pinned > 0 || undefined}
      className={cn("-mx-2 rounded-lg px-2 py-1 transition-colors motion-reduce:transition-none", editor.active === pos && "bg-muted/60")}
      onMouseEnter={() => editor.setActive(pos)}
      onMouseLeave={() => editor.setActive(null)}
      onFocus={() => editor.setActive(pos)}
      onBlur={() => editor.setActive(null)}
    >
      <WeightRowLayout
        lead={<RowLead editor={editor} row={row} i={i} pos={pos} />}
        network={<RowChainField chain={chain} label={t("baskets.dialog.rowNetwork", { name })} fixed={cash} onChange={onChooseChain} />}
        slider={
          <Slider
            aria-label={cash ? t("baskets.dialog.stableShare") : t("baskets.dialog.rowWeight", { n: i + 1 })}
            min={0}
            max={100}
            step={0.5}
            value={[row.bps / 100]}
            onValueChange={([v]) => editor.setWeight(i, (v ?? 0) * 100)}
          />
        }
        input={
          <WeightInput
            id={weightInputId(i)}
            label={cash ? t("baskets.dialog.stablePercent") : t("baskets.dialog.rowWeightPercent", { n: i + 1 })}
            bps={row.bps}
            onCommit={(bps) => editor.setWeight(i, bps)}
          />
        }
        pin={<PinButton label={t("baskets.dialog.pin", { name })} pinned={row.pinned > 0} onClick={() => editor.togglePin(i)} />}
        menu={
          <RowMenu
            label={t("baskets.dialog.rowActions", { name })}
            token={cash ? undefined : editor.metaOf(row)}
            removeLabel={cash ? t("baskets.dialog.removeStable") : t("baskets.dialog.removeRow", { n: i + 1 })}
            canRemove={editor.rows.length > 1}
            onRemove={() => editor.remove(i)}
            alternatives={(row.alternatives ?? []).length}
            {...(!cash && row.token && { onAddAlternative })}
          />
        }
        notes={rowNotes({ editor, row, i }) ?? undefined}
      />
    </li>
  );
}
