import { useEffect, useRef, useState } from "react";
import { CheckCircle2Icon, PencilIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketChains, BatchSplit, shareText, useChainCosts, type ChainCosts } from "./basket-by-chain";
import { BasketEffect } from "./basket-effect";
import { batchLimit } from "./basket-liquidity";
import { BasketNotes } from "./basket-notes";
import { BatchLimitLine } from "./basket-places";
import type { BasketEditor } from "./use-basket-editor";
import { ChainBar } from "./weight-bar";
import { TOTAL } from "./weight-math";

/** "Total 100% ✓", what is pinned, and what an edit did to a pin or left at 0%. */
function RailTotal({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, summary, released, ready } = editor;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <p className="flex items-center gap-2" aria-live="polite" data-testid="basket-total">
          <span className="text-xs text-muted-foreground">{t("baskets.editor.total")}</span>
          <b className={cn("text-2xl leading-8 font-semibold tracking-tight tabular-nums", rows.length === 0 && "text-muted-foreground")}>
            {shareText(summary.total)}
          </b>
          {ready && summary.total === TOTAL && <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />}
        </p>
        {summary.pinnedRows > 0 && (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{t("baskets.dialog.pinnedShare", { pct: shareText(summary.pinned) })}</span>
        )}
      </div>
      {(summary.zeroRows > 0 || released.length > 0) && (
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs" aria-live="polite">
          {summary.zeroRows > 0 && <span className="text-warning">{t.plural("baskets.dialog.zeroRows", summary.zeroRows)}</span>}
          {released.length > 0 && <span>{t("baskets.dialog.unpinned", { list: released.join(", ") })}</span>}
        </p>
      )}
    </div>
  );
}

/** The bar by chain, linked to the rows: pointing at a segment tints its row, a click goes to its weight. */
function RailBar({ editor, costs }: { editor: BasketEditor; costs: ChainCosts }) {
  const t = useT();
  if (editor.rows.length === 0) return null;
  const shares = [
    ...costs.groups.map((g) => `${chainShortName(g.chain)} ${shareText(g.bps)}`),
    ...(costs.cashBps > 0 ? [`${t("baskets.bar.stablecoins")} ${shareText(costs.cashBps)}`] : []),
  ];
  return (
    <ChainBar
      chain={editor.form.chain}
      entries={editor.entries}
      label={t("baskets.bar.weights", { list: shares.join(", ") })}
      nameOf={editor.nameOf}
      active={editor.active}
      onHover={editor.setActive}
      onPick={editor.focusRow}
    />
  );
}

/** The total and the bar on their own: what stays in view over the rows where the window has no room for the rail beside them. */
export function BasketTotal({ editor }: { editor: BasketEditor }) {
  const costs = useChainCosts(editor);
  return (
    <div className="flex flex-col gap-2">
      <RailTotal editor={editor} />
      <RailBar editor={editor} costs={costs} />
    </div>
  );
}

/** The typical batch every cost in the window is counted at, and what it means for this basket. */
function RailBatch({ editor, costs }: { editor: BasketEditor; costs: ChainCosts }) {
  const t = useT();
  const { rows, batch, liquidity } = editor;
  const chain = editor.form.chain;
  const limit = editor.looked.length > 0 && batch.usd !== null ? batchLimit(rows, (token, on) => liquidity.profileOf(on ?? chain, token), batch.usd) : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="b-batch" className="text-sm font-normal whitespace-nowrap text-muted-foreground">
          {t("liquidity.batch.label")}
        </Label>
        <Input
          id="b-batch"
          inputMode="decimal"
          autoComplete="off"
          className="w-24 bg-popover text-right tabular-nums @max-[1120px]/basket:lg:w-[4.5rem]"
          value={batch.text}
          onChange={(e) => batch.set(e.target.value)}
          aria-invalid={batch.usd === null || undefined}
          aria-describedby="b-batch-hint"
        />
      </div>
      {/* With nothing to measure yet the hint is the only thing to say here; later the limit line takes its place. */}
      <p id="b-batch-hint" className={rows.length === 0 ? "text-xs text-muted-foreground" : "sr-only"}>
        {t("liquidity.batch.hint")}
      </p>
      {limit && <BatchLimitLine limit={limit} nameOf={(row) => editor.nameOf(row, rows.indexOf(row))} />}
      <BatchSplit costs={costs} chain={chain} />
    </div>
  );
}

/** The description's field, opened in place: the caret goes where the typing is; leaving it or Escape folds it again. */
function DescriptionField({ editor, onDone }: { editor: BasketEditor; onDone: () => void }) {
  const t = useT();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="b-desc" className="text-xs font-medium text-muted-foreground">
        {t("baskets.dialog.descriptionLabel")}
      </Label>
      <Textarea
        id="b-desc"
        ref={ref}
        rows={3}
        value={editor.form.description}
        maxLength={300}
        onChange={(e) => editor.patch({ description: e.target.value })}
        onBlur={onDone}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // The first Escape folds the field; the window's own comes second.
          e.stopPropagation();
          onDone();
        }}
        placeholder={t("baskets.dialog.optional")}
        className="max-h-40 min-h-16 bg-popover"
      />
    </div>
  );
}

/** The description: rarely touched, so it is one line until asked for. */
function RailDescription({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const text = editor.form.description;
  if (open) return <DescriptionField editor={editor} onDone={() => setOpen(false)} />;
  if (!text.trim())
    return (
      <Button type="button" variant="ghost" size="sm" className="-my-1 -ml-2 self-start font-normal text-muted-foreground" onClick={() => setOpen(true)}>
        <PlusIcon data-icon="inline-start" />
        {t("baskets.editor.addDescription")}
      </Button>
    );
  return (
    <div className="flex items-start gap-1">
      <p className="line-clamp-2 min-w-0 flex-1 text-xs break-words text-muted-foreground" title={text}>
        {text}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="-my-1.5 -mr-1.5 shrink-0 text-muted-foreground"
        aria-label={t("baskets.dialog.descriptionLabel")}
        onClick={() => setOpen(true)}
      >
        <PencilIcon />
      </Button>
    </div>
  );
}

/**
 * The basket as a whole, beside the rows: the total, the bar and the chains, the typical batch and what limits it, what the
 * strategies buy next, the notes and the description. A block with nothing to say is not drawn; a rule parts the ones that are.
 * `total={false}` leaves the total and the bar out, where `BasketTotal` already shows them over the rows.
 */
export function BasketRail({ editor, total = true, className }: { editor: BasketEditor; total?: boolean; className?: string }) {
  const t = useT();
  const { editing, rows } = editor;
  const costs = useChainCosts(editor);
  return (
    <aside
      aria-label={t("baskets.editor.summaryLabel")}
      className={cn("flex flex-col gap-3.5 rounded-xl bg-muted/60 p-4 *:not-first:border-t *:not-first:pt-3.5", className)}
    >
      {(total || rows.length > 0) && (
        <div className="flex flex-col gap-3">
          {total && <RailTotal editor={editor} />}
          {total && <RailBar editor={editor} costs={costs} />}
          <BasketChains costs={costs} />
        </div>
      )}
      <RailBatch editor={editor} costs={costs} />
      {editing && (
        <BasketEffect
          basketId={editing.id}
          items={rows.map((r) => ({ token: r.token, weightBps: r.bps, ...(r.chain && { chain: r.chain }) }))}
          note={<p className="text-xs text-muted-foreground">{t("baskets.dialog.editNote")}</p>}
        />
      )}
      <BasketNotes chain={editor.form.chain} rows={rows} tokens={editor.lookups.tokens} />
      <div className="flex flex-col">
        <RailDescription editor={editor} />
      </div>
    </aside>
  );
}
