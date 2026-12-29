import { useEffect, useRef, useState } from "react";
import type { ChainKey, PlacementOption } from "@diversify/shared";
import { AssetPicker } from "@/components/common/asset-picker";
import { BuyContext } from "@/hooks/buy-context";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketRow, lineColumns } from "./basket-row";
import { expanderId, SLIDER_ROWS } from "./row-parts";
import { SplitEqually } from "./split-equally";
import { type BasketEditor, weightInputId } from "./use-basket-editor";
import { rowKey } from "./weight-math";

/** Under this width of the list a row is two lines and one row is open at a time, as on a phone (the same number as in basket-row). */
const TWO_LINES_PX = 560;

/** The column header over the rows: decoration for the eye (every control names itself), with "Split equally" over the weights. */
function ColumnHeader({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const long = editor.rows.length > SLIDER_ROWS;
  return (
    <div
      className={cn(
        lineColumns(long),
        "z-10 h-[30px] min-h-0 rounded-none border-b border-border bg-popover py-0 text-xs text-muted-foreground lg:sticky lg:top-11",
        "@max-[559px]/ledger:flex @max-[559px]/ledger:justify-end @min-[560px]/ledger:h-[30px]",
      )}
    >
      <span aria-hidden="true" className="@max-[559px]/ledger:hidden" />
      <span aria-hidden="true" className="@max-[559px]/ledger:hidden">
        {t("baskets.editor.colAsset")}
      </span>
      <span aria-hidden="true" className="@max-[559px]/ledger:hidden">
        {t("baskets.editor.colChain")}
      </span>
      <span aria-hidden="true" className="@max-[559px]/ledger:hidden">
        {t("baskets.editor.colOneBuy")}
      </span>
      <span className="flex items-center justify-between gap-2 @min-[560px]/ledger:col-span-3 @min-[720px]/ledger:col-span-4">
        <span aria-hidden="true" className="@max-[559px]/ledger:hidden">
          {t("baskets.dialog.weightColumn")}
        </span>
        <SplitEqually editor={editor} className="-mr-1.5 h-6 gap-1 px-1.5 text-xs" />
      </span>
    </div>
  );
}

/** Escape in the rows before the window gets it: a percent box being typed in takes its saved value back, open details close. */
function useRowEscape(root: React.RefObject<HTMLDivElement | null>, close: (i: number) => void) {
  const onClose = useRef(close);
  useEffect(() => {
    onClose.current = close;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = e.target;
      if (e.key !== "Escape" || !(at instanceof HTMLElement) || !root.current?.contains(at)) return;
      if (at instanceof HTMLInputElement && at.dataset.weight !== undefined) {
        if (at.value === at.defaultValue) return;
        at.value = at.defaultValue;
        at.select();
        e.stopPropagation();
        return;
      }
      // In the details, or on the expander of a row that is open.
      const from = at.closest<HTMLElement>("[data-row-details]") ?? at.closest<HTMLElement>("[data-row-details-of][aria-expanded=true]");
      if (!from) return;
      e.stopPropagation();
      const i = Number(from.dataset.rowDetails ?? from.dataset.rowDetailsOf);
      onClose.current(i);
      document.getElementById(expanderId(i))?.focus();
    };
    // On the window, capturing: the dialog listens on the document the same way, and this must come first.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [root]);
}

/**
 * The rows of the basket editor: the column header, one line per row with its details, and the two pickers a row opens (a token
 * for the row, on its chain or another; an alternative). Everything it shows and does comes from `editor`; the window around it
 * knows nothing of a row. The list is its own container (`ledger`): a row fits whatever width it is given.
 */
export function BasketRows({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, entries } = editor;
  const root = useRef<HTMLDivElement>(null);
  /** The rows whose details are open, by what they hold: a row keeps its details when others are added or removed. */
  const [open, setOpen] = useState<readonly string[]>([]);
  const [pickingRow, setPickingRow] = useState<{ index: number; chain: ChainKey } | null>(null);
  /** The row an alternative is being picked for. */
  const [pickingAlternative, setPickingAlternative] = useState<number | null>(null);
  const alternativeOf = pickingAlternative === null ? undefined : rows[pickingAlternative];
  const picked = pickingRow ? rows[pickingRow.index] : undefined;
  const largest = Math.max(0, ...rows.map((r) => r.bps));

  const toggle = (key: string) =>
    setOpen((now) => {
      if (now.includes(key)) return now.filter((k) => k !== key);
      return (root.current?.clientWidth ?? TWO_LINES_PX) < TWO_LINES_PX ? [key] : [...now, key];
    });
  useRowEscape(root, (i) => {
    const row = rows[i];
    if (row) setOpen((now) => now.filter((k) => k !== rowKey(row)));
  });
  /** To the percent box of the row shown above or below, once the weights the last box changed are drawn. */
  const move = (pos: number, by: 1 | -1) => {
    const next = entries[pos + by];
    if (!next) return;
    requestAnimationFrame(() => {
      const box = document.getElementById(weightInputId(next.i));
      box?.closest<HTMLElement>("[data-slot=input-group]")?.scrollIntoView({ block: "nearest" });
      box?.focus({ preventScroll: true });
    });
  };
  /** Another option in a row's place: its details stay open, now on the new token. */
  const use = (i: number, key: string, option: PlacementOption) => {
    const next = rowKey({ token: option.address, ...(option.chain !== editor.form.chain && { chain: option.chain }) });
    setOpen((now) => now.map((k) => (k === key ? next : k)));
    editor.pick(i, { chain: option.chain, address: option.address });
  };

  return (
    <div ref={root} className="@container/ledger min-w-0">
      <ColumnHeader editor={editor} />
      <ul className="flex flex-col">
        {entries.map(({ row, i }, pos) => {
          const key = rowKey(row);
          return (
            <BasketRow
              key={i}
              editor={editor}
              row={row}
              i={i}
              pos={pos}
              actions={{
                open: open.includes(key),
                onToggle: () => toggle(key),
                onMove: (by) => move(pos, by),
                // An empty row moves to another chain at once; any other choice goes through the picker on that chain.
                onChoose: (chain) => (chain === editor.chainOf(row) || !editor.chooseChain(i, chain)) && setPickingRow({ index: i, chain }),
                onAddAlternative: () => setPickingAlternative(i),
                onUse: (option) => use(i, key, option),
                largest,
              }}
            />
          );
        })}
      </ul>
      {pickingRow && (
        <BuyContext value={{ ...editor.buySize, ...(picked && { buyUsd: editor.buyUsdOf(picked) }) }}>
          <AssetPicker
            basket
            open
            onOpenChange={(o) => !o && setPickingRow(null)}
            chain={pickingRow.chain}
            title={t("baskets.dialog.chooseToken")}
            coin="wrapped"
            selection={{
              mode: "single",
              value: null,
              onPick: (address) => editor.pick(pickingRow.index, { chain: pickingRow.chain, address }),
              onPickRef: (token) => editor.pick(pickingRow.index, token),
            }}
          />
        </BuyContext>
      )}
      <AssetPicker
        basket
        open={pickingAlternative !== null}
        onOpenChange={(o) => !o && setPickingAlternative(null)}
        chain={alternativeOf ? editor.chainOf(alternativeOf) : editor.form.chain}
        title={t("baskets.dialog.alternativeTitle", { name: (alternativeOf && editor.metaOf(alternativeOf)?.symbol) ?? "" })}
        selection={{
          mode: "single",
          value: null,
          onPick: (asset) => {
            const i = pickingAlternative;
            setPickingAlternative(null);
            if (i !== null) editor.addAlternative(i, asset);
          },
        }}
      />
    </div>
  );
}
