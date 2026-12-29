import { type ReactNode, useState } from "react";
import { CircleDollarSignIcon, PlusIcon, SearchIcon } from "lucide-react";
import { CASH } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { AssetPicker } from "@/components/common/asset-picker";
import { RetryLine } from "@/components/common/states";
import { useT } from "@/lib/i18n";
import { roomFor } from "./add-tokens";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { type BasketEditor, MAX_ITEMS } from "./use-basket-editor";
import { listedOn } from "./weight-math";

/** The two ways to add tokens, for whoever shows their buttons (the toolbar, or the empty basket): what opens them, and the dialogs. */
export interface AddToBasket {
  /** "Add tokens…": the token picker, many at once, on the basket's chain. */
  pick: () => void;
  /** "Find an asset": the finder, which can add a token of any chain. */
  find: () => void;
  /** Both dialogs; rendered once, next to the window's content. */
  dialogs: ReactNode;
}

export function useAddToBasket(editor: BasketEditor): AddToBasket {
  const t = useT();
  const { rows } = editor;
  const chain = editor.form.chain;
  const [picking, setPicking] = useState(false);
  const [finding, setFinding] = useState(false);
  return {
    pick: () => setPicking(true),
    find: () => setFinding(true),
    dialogs: (
      <>
        <AssetPicker
          basket
          open={picking}
          onOpenChange={setPicking}
          chain={chain}
          title={t("pickers.dialog.title")}
          coin="wrapped"
          selection={{
            mode: "multi",
            taken: rows.flatMap((row) =>
              row.token && row.token !== CASH ? [row.token, ...(row.alternatives ?? [])].map((address) => ({ chain: editor.chainOf(row), address })) : [],
            ),
            room: roomFor(rows, MAX_ITEMS),
            max: MAX_ITEMS,
            onAdd: editor.addPicked,
          }}
        />
        <AssetFinderDialog
          open={finding}
          onOpenChange={setFinding}
          add={{
            onAdd: (option) => {
              setFinding(false);
              editor.addFound(option);
            },
            has: (o) => listedOn(rows, o.chain === chain ? undefined : o.chain).some((token) => token.toLowerCase() === o.address.toLowerCase()),
            full: roomFor(rows, MAX_ITEMS) < 1,
          }}
        />
      </>
    ),
  };
}

/**
 * Over the rows: "Tokens 12 of 60", then what narrows the list (`filters`: "Find in basket" and "N need a look" go here), then the
 * ways to add. One line, 44 px; a lookup that failed says so under it. The window's one primary button is Save, so these are quiet.
 */
export function BasketToolbar({ editor, add, filters, className }: { editor: BasketEditor; add: AddToBasket; filters?: ReactNode; className?: string }) {
  const t = useT();
  const { rows, full, liquidity, lookups } = editor;
  const hasCash = rows.some((r) => r.token === CASH);
  const fullTitle = full ? t("baskets.dialog.full", { max: MAX_ITEMS }) : undefined;
  return (
    <div className={className}>
      <div className="flex min-h-11 flex-wrap items-center gap-x-2">
        <h3 id="b-alloc" className="flex shrink-0 items-baseline gap-2 text-base font-semibold">
          {t("baskets.editor.tokens")}
          <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("baskets.dialog.itemsOf", { count: rows.length, max: MAX_ITEMS })}</span>
        </h3>
        <div className="flex min-w-0 flex-1 items-center gap-2" data-slot="basket-filters">
          {filters}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="sm" disabled={full || hasCash} title={fullTitle} onClick={editor.addCash}>
            <CircleDollarSignIcon data-icon="inline-start" />
            <span className="@max-[1120px]/basket:sr-only">{t("baskets.editor.stableShare")}</span>
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={full} title={fullTitle} onClick={add.find}>
            <SearchIcon data-icon="inline-start" />
            {t("baskets.finder.trigger")}
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={full} title={fullTitle} onClick={add.pick}>
            <PlusIcon data-icon="inline-start" />
            {t("baskets.dialog.addToken")}
          </Button>
        </div>
      </div>
      {(liquidity.failed || lookups.failed.length > 0) && (
        <RetryLine
          className="pb-2"
          text={t("baskets.table.failed")}
          onRetry={() => {
            if (liquidity.failed) liquidity.retry();
            lookups.retry();
          }}
        />
      )}
    </div>
  );
}

/** A new basket before its first token: what to do, in the place the rows will take. */
export function EmptyBasket({ add }: { add: AddToBasket }) {
  const t = useT();
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-6 py-10 text-center sm:py-14">
      <h3 id="b-alloc" className="text-base font-semibold">
        {t("baskets.editor.empty")}
      </h3>
      <p className="mb-2.5 text-sm text-muted-foreground">{t("baskets.finder.desc")}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" onClick={add.find}>
          <SearchIcon data-icon="inline-start" />
          {t("baskets.finder.trigger")}
        </Button>
        <Button type="button" variant="outline" onClick={add.pick}>
          <PlusIcon data-icon="inline-start" />
          {t("baskets.dialog.addToken")}
        </Button>
      </div>
    </div>
  );
}
