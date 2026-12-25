import { useState } from "react";
import type { ChainKey } from "@diversify/shared";
import { AssetPicker } from "@/components/common/asset-picker";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketRow } from "./basket-row";
import { WEIGHT_COLUMNS } from "./row-parts";
import type { BasketEditor } from "./use-basket-editor";

/** From this many rows the list tightens up so a long basket still fits on a screen or two. */
const LONG_BASKET = 8;

/**
 * The rows of the basket editor: the column header, one line per row, and the two pickers a row opens (another token on another
 * chain, an alternative). Everything it shows and does comes from `editor`; the window around it knows nothing of a row.
 */
export function BasketRows({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, entries } = editor;
  const [pickingRow, setPickingRow] = useState<{ index: number; chain: ChainKey } | null>(null);
  /** The row an alternative is being picked for. */
  const [pickingAlternative, setPickingAlternative] = useState<number | null>(null);
  const alternativeOf = pickingAlternative === null ? undefined : rows[pickingAlternative];
  return (
    <>
      <div aria-hidden="true" className={cn("hidden items-center gap-x-2 text-xs text-muted-foreground md:grid", WEIGHT_COLUMNS)}>
        <span className="pl-5">{t("pickers.dialog.colToken")}</span>
        <span>{t("pickers.dialog.colNetwork")}</span>
        <span className="col-span-2">{t("baskets.dialog.weightColumn")}</span>
      </div>
      <ul className={cn("flex flex-col", rows.length > LONG_BASKET ? "gap-1" : "gap-2")}>
        {entries.map(({ row, i }, pos) => (
          <BasketRow
            key={i}
            editor={editor}
            row={row}
            i={i}
            pos={pos}
            // A row with a token keeps it until a token of the other chain is picked.
            onChooseChain={(chain) => !editor.chooseChain(i, chain) && setPickingRow({ index: i, chain })}
            onAddAlternative={() => setPickingAlternative(i)}
          />
        ))}
      </ul>
      {pickingRow && (
        <AssetPicker
          open
          onOpenChange={(open) => !open && setPickingRow(null)}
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
      )}
      <AssetPicker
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
    </>
  );
}
