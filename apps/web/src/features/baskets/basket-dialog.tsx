import { useState } from "react";
import { CheckCircle2Icon, CircleDollarSignIcon, HistoryIcon, PlusIcon, SearchIcon } from "lucide-react";
import { CASH } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DraftNotice, DraftStatusLine } from "@/components/common/draft-notice";
import { Modal } from "@/components/common/modal";
import { AssetPicker } from "@/components/common/asset-picker";
import { BasketChainField } from "./basket-chain-field";
import { RetryLine } from "@/components/common/states";
import { BuyContext } from "@/hooks/buy-context";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { roomFor } from "./add-tokens";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { BasketByChain } from "./basket-by-chain";
import { BasketEffect } from "./basket-effect";
import { batchLimit } from "./basket-liquidity";
import { BasketPlaces } from "./basket-places";
import { BasketRows } from "./basket-rows";
import { SaveProblem } from "./save-problem";
import { SplitEqually } from "./split-equally";
import type { BasketTarget } from "./basket-form";
import { type BasketEditor, MAX_ITEMS, useBasketEditor } from "./use-basket-editor";
import { BasketNotes } from "./basket-notes";
import { WeightBar } from "./weight-bar";
import { listedOn, TOTAL } from "./weight-math";

export type { BasketTarget } from "./basket-form";

const LABEL = "text-sm font-normal text-muted-foreground";

export function BasketDialog({ target, sectors, onClose }: { target: BasketTarget | null; sectors: string[]; onClose: () => void }) {
  return target ? (
    <Editor key={target.basket?.id ?? (target.copy ? `copy-${target.copy.of.id}` : "new")} target={target} sectors={sectors} onClose={onClose} />
  ) : null;
}

/** Right of the title: the form was refilled from a draft, and where the autosave is. */
function DraftHeader({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { editing, draft } = editor;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-live="polite">
      {draft.state === "restored" && (
        <span className="inline-flex items-center gap-1.5" data-draft="restored" title={editing ? t("drafts.differs") : undefined}>
          <HistoryIcon className="size-4 text-primary" aria-hidden="true" />
          {t("drafts.restored")}
          {editing && <span className="sr-only">{t("drafts.differs")}</span>}
        </span>
      )}
      {draft.dirty &&
        !draft.atRisk &&
        (draft.status === "saved" ? (
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />
            {t("drafts.saved")}
          </span>
        ) : (
          <DraftStatusLine status={draft.status} />
        ))}
    </div>
  );
}

/** Name, sector, description and the base network. */
function BasketFields({ editor, sectors }: { editor: BasketEditor; sectors: string[] }) {
  const t = useT();
  const { form, rows, patch } = editor;
  const nameMissing = Boolean(editor.error && !form.name.trim()) || undefined;
  const includedNetworks = [...new Set(rows.filter((row) => row.token !== CASH).map(editor.chainOf))];
  return (
    <>
      <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
        <Field className="gap-1.5" data-invalid={nameMissing}>
          <FieldLabel htmlFor="b-name" className={LABEL}>
            {t("baskets.dialog.name")}
          </FieldLabel>
          <Input
            id="b-name"
            size="xl"
            value={form.name}
            maxLength={60}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder={t("baskets.dialog.namePlaceholder")}
            aria-invalid={nameMissing}
            autoComplete="off"
          />
        </Field>
        <Field className="gap-1.5">
          <FieldLabel htmlFor="b-sector" className={LABEL}>
            {t("baskets.dialog.sector")}
          </FieldLabel>
          <Input
            id="b-sector"
            size="xl"
            list="b-sectors"
            value={form.sector}
            maxLength={40}
            onChange={(e) => patch({ sector: e.target.value })}
            placeholder={t("baskets.dialog.sectorPlaceholder")}
            autoComplete="off"
          />
          <datalist id="b-sectors">
            {sectors.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </Field>
      </div>
      <Field className="gap-1.5">
        <FieldLabel htmlFor="b-desc" className={LABEL}>
          {t("baskets.dialog.descriptionLabel")}
        </FieldLabel>
        <Textarea
          id="b-desc"
          rows={1}
          value={form.description}
          maxLength={300}
          onChange={(e) => patch({ description: e.target.value })}
          placeholder={t("baskets.dialog.optional")}
          className="max-h-40 min-h-11"
        />
      </Field>
      <BasketChainField chain={form.chain} fixed={Boolean(editor.editing)} included={includedNetworks} onChange={editor.setBaseChain} />
    </>
  );
}

/** The total stays in view while a long basket scrolls under it: the heading, the bar, the total and what is pinned. */
function WeightsHead({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, entries, summary, released } = editor;
  return (
    <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 bg-popover px-4 pt-2 pb-1 sm:-mx-6 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <h3 id="b-alloc" className="flex items-baseline gap-2 text-base font-semibold">
          {t("baskets.dialog.weights")}
          <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("baskets.dialog.itemsOf", { count: rows.length, max: MAX_ITEMS })}</span>
        </h3>
        <SplitEqually editor={editor} className="-mr-2 text-foreground" />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:flex-nowrap">
        <WeightBar
          className="min-w-0 flex-1"
          showValues
          chain={editor.form.chain}
          items={entries.map(({ row }) => ({ token: row.token || null, bps: row.bps, ...(row.chain && { chain: row.chain }) }))}
          legend={false}
          labels={entries.map(({ row, i }) => editor.nameOf(row, i))}
          activeIndex={editor.active}
          onSegmentHover={editor.setActive}
          onSegmentClick={editor.focusRow}
        />
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold tabular-nums",
            summary.total === TOTAL ? "text-success" : "text-destructive",
          )}
          aria-live="polite"
        >
          {t("baskets.dialog.total", { pct: formatPct(summary.total / 100, { digits: 2 }) })}
          {summary.total === TOTAL && <CheckCircle2Icon className="size-4" aria-hidden="true" />}
        </span>
      </div>
      {(summary.pinnedRows > 0 || summary.zeroRows > 0 || released.length > 0) && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {summary.pinnedRows > 0 && <span>{t("baskets.dialog.pinnedShare", { pct: formatPct(summary.pinned / 100, { digits: 2 }) })}</span>}
          {summary.zeroRows > 0 && <span className="text-warning">{t.plural("baskets.dialog.zeroRows", summary.zeroRows)}</span>}
          {released.length > 0 && <span className="text-foreground">{t("baskets.dialog.unpinned", { list: released.join(", ") })}</span>}
        </p>
      )}
    </div>
  );
}

/** The typical batch every cost in the window is counted at. */
function BatchField({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { batch } = editor;
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor="b-batch" className={cn(LABEL, "whitespace-nowrap")}>
        {t("liquidity.batch.label")}
      </Label>
      <Input
        id="b-batch"
        size="lg"
        inputMode="decimal"
        autoComplete="off"
        className="w-24 text-right tabular-nums"
        value={batch.text}
        onChange={(e) => batch.set(e.target.value)}
        aria-invalid={batch.usd === null || undefined}
        aria-describedby="b-batch-hint"
      />
      <span id="b-batch-hint" className="sr-only">
        {t("liquidity.batch.hint")}
      </span>
    </div>
  );
}

/** What the lookups say of the basket as a whole: a failed one with its retry, and where the batch is bought and what limits it. */
function BasketChecks({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, liquidity, lookups, batch } = editor;
  const chain = editor.form.chain;
  return (
    <>
      {(liquidity.failed || lookups.failed.length > 0) && (
        <RetryLine
          text={t("baskets.table.failed")}
          onRetry={() => {
            if (liquidity.failed) liquidity.retry();
            lookups.retry();
          }}
        />
      )}
      {editor.looked.length > 0 && batch.usd !== null && (
        <BasketPlaces
          chain={chain}
          rows={rows}
          limit={batchLimit(rows, (token, on) => liquidity.profileOf(on ?? chain, token), batch.usd)}
          nameOf={(row) => editor.nameOf(row, rows.indexOf(row))}
        />
      )}
    </>
  );
}

/** "Add tokens…", "Find an asset" and the stablecoin share, with the two dialogs the first two open. */
function AddToBasket({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { rows, full } = editor;
  const chain = editor.form.chain;
  const [picking, setPicking] = useState(false);
  /** The asset finder, opened from the basket: it can add a token of any chain. */
  const [finding, setFinding] = useState(false);
  return (
    <>
      <div className="-mx-2 flex flex-wrap items-center gap-x-1 gap-y-1">
        <Button type="button" variant="ghost" disabled={full} onClick={() => setPicking(true)}>
          <PlusIcon data-icon="inline-start" />
          {t("baskets.dialog.addToken")}
        </Button>
        <span aria-hidden="true" className="h-5 w-px bg-border max-sm:hidden" />
        <Button type="button" variant="ghost" disabled={full} onClick={() => setFinding(true)}>
          <SearchIcon data-icon="inline-start" />
          {t("baskets.finder.trigger")}
        </Button>
        {!rows.some((r) => r.token === CASH) && (
          <>
            <span aria-hidden="true" className="h-5 w-px bg-border max-sm:hidden" />
            <Button type="button" variant="ghost" className="text-muted-foreground" disabled={full} onClick={editor.addCash}>
              <CircleDollarSignIcon data-icon="inline-start" />
              {t("baskets.dialog.addStable")}
            </Button>
          </>
        )}
      </div>
      <AssetPicker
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
  );
}

/** The weights: the sticky head, the rows (or the same basket by chain), the ways to add, and what the basket means for its strategies. */
function Weights({ editor }: { editor: BasketEditor }) {
  const t = useT();
  const { editing, rows, ready, full } = editor;
  const chain = editor.form.chain;
  /** The rows as edited, or grouped by the engine's chain (read-only; only for a basket that spans chains). */
  const [view, setView] = useState<"list" | "chain">("list");
  const byChain = editor.multi && view === "chain";
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="b-alloc" aria-describedby="b-alloc-hint">
      <WeightsHead editor={editor} />
      {editor.multi && (
        <SegmentedControl size="default" aria-label={t("baskets.byChain.view")} value={view} onValueChange={(v) => setView(v as "list" | "chain")}>
          <SegmentedControlItem value="list">{t("baskets.byChain.list")}</SegmentedControlItem>
          <SegmentedControlItem value="chain">{t("baskets.byChain.byChain")}</SegmentedControlItem>
        </SegmentedControl>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p id="b-alloc-hint" className="text-xs text-muted-foreground">
          {byChain ? t("baskets.byChain.engine") : t("baskets.dialog.weightsHint")}
        </p>
        {editor.looked.length > 0 && <BatchField editor={editor} />}
      </div>
      <BasketChecks editor={editor} />
      {byChain && <BasketByChain basketId={editing?.id} chain={chain} rows={rows} rowName={editor.nameOf} depositUsd={editor.batchUsd} />}
      {/* Kept mounted under By chain, so a row's open picker or typed weight survives switching views. */}
      <div hidden={byChain} className={byChain ? undefined : "contents"}>
        <BasketRows editor={editor} />
      </div>
      <AddToBasket editor={editor} />
      <BasketNotes chain={chain} rows={rows} tokens={editor.lookups.tokens} />
      {full && <p className="text-sm text-muted-foreground">{t("baskets.dialog.full", { max: MAX_ITEMS })}</p>}
      {!ready && (
        <p role="status" className="text-sm text-warning">
          {t("baskets.dialog.emptyShare")}
        </p>
      )}
      {editing && (
        <>
          <p className="text-xs text-muted-foreground">{t("baskets.dialog.editNote")}</p>
          <BasketEffect basketId={editing.id} items={rows.map((r) => ({ token: r.token, weightBps: r.bps, ...(r.chain && { chain: r.chain }) }))} />
        </>
      )}
    </section>
  );
}

function Editor({ target, sectors, onClose }: { target: BasketTarget; sectors: string[]; onClose: () => void }) {
  const t = useT();
  const editor = useBasketEditor(target, onClose);
  const { editing, draft, ready } = editor;
  /** Discard the draft: on its own ("discard"), or because the window closes and no draft could be kept ("close"). */
  const [askDiscard, setAskDiscard] = useState<"discard" | "close" | null>(null);
  // A kept draft survives closing: only an edit the browser could not keep asks first.
  const requestClose = () => (draft.atRisk ? setAskDiscard("close") : onClose());

  return (
    <BuyContext value={editor.buySize}>
      <Modal
        open
        onOpenChange={(o) => !o && requestClose()}
        size="xl"
        title={<span className="text-xl font-semibold">{editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}</span>}
        description={t("baskets.dialog.description")}
        headerAside={<DraftHeader editor={editor} />}
        contentClassName="sm:max-w-6xl"
        headerClassName="border-b-0 sm:px-6 sm:pt-5 sm:pr-14"
        bodyClassName="p-4 sm:px-6 sm:pt-3 sm:pb-5"
        footerClassName="flex-row flex-wrap justify-end gap-2 bg-popover max-sm:*:data-[control=button]:w-auto"
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-col gap-1 text-sm empty:hidden max-sm:basis-full sm:flex-1" aria-live="polite">
              {editor.error && <SaveProblem message={editor.error} about={editor.errorAbout} atRisk={draft.atRisk} />}
              {!ready && (
                <p id="b-save-reason" className="text-muted-foreground">
                  {t("baskets.dialog.saveNeedsShares")}
                </p>
              )}
            </div>
            {draft.dirty && (
              <Button variant="ghost" onClick={() => setAskDiscard("discard")}>
                {t("drafts.discard")}
              </Button>
            )}
            <Button variant="outline" onClick={requestClose}>
              {draft.atRisk ? t("common.cancel") : t("common.close")}
            </Button>
            <Button onClick={() => void editor.submit()} loading={editor.saving} disabled={!ready} aria-describedby={ready ? undefined : "b-save-reason"}>
              {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
            </Button>
          </>
        }
      >
        <div ref={editor.bodyRef}>
          <FieldGroup className="gap-4">
            <DraftNotice
              state={draft.state === "restored" ? null : draft.state}
              hasSaved={Boolean(editing)}
              onUse={draft.restore}
              onDiscard={draft.discard}
              onKeepMine={draft.keepMine}
              onTakeOther={draft.takeOther}
            />
            <BasketFields editor={editor} sectors={sectors} />
            <Weights editor={editor} />
          </FieldGroup>
        </div>
      </Modal>
      {editor.secondChainDialog}
      <ConfirmDialog
        open={askDiscard !== null}
        onOpenChange={(o) => !o && setAskDiscard(null)}
        title={t("drafts.discardTitle")}
        description={t("drafts.discardDesc")}
        confirmLabel={t("drafts.discard")}
        cancelLabel={t("strategies.dialog.keepEditing")}
        variant="warning"
        onConfirm={() => {
          const closing = askDiscard === "close";
          draft.discard();
          if (closing) onClose();
        }}
      />
    </BuyContext>
  );
}
