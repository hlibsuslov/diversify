import { useState } from "react";
import { CheckCircle2Icon, HistoryIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DraftNotice, DraftStatusLine } from "@/components/common/draft-notice";
import { Mascot } from "@/components/common/mascot";
import { Modal } from "@/components/common/modal";
import { writingMood } from "@/components/common/window-form";
import { BuyContext } from "@/hooks/buy-context";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { BasketChainField } from "./basket-chain-field";
import type { BasketTarget } from "./basket-form";
import { BasketRail, BasketTotal } from "./basket-rail";
import { BasketRows } from "./basket-rows";
import { BasketToolbar, EmptyBasket, useAddToBasket } from "./basket-toolbar";
import { SaveProblem } from "./save-problem";
import { type BasketEditor, useBasketEditor } from "./use-basket-editor";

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

/** Name, sector and the base network, in one row over both panes. */
function BasketFields({ editor, sectors }: { editor: BasketEditor; sectors: string[] }) {
  const t = useT();
  const { form, patch } = editor;
  const nameMissing = Boolean(editor.error && !form.name.trim()) || undefined;
  return (
    <div
      className={cn(
        "grid shrink-0 items-end gap-x-4 gap-y-3 sm:grid-cols-[minmax(0,1fr)_220px]",
        // A new basket's network choice is wide: it takes a line of its own until the window has room for three cells.
        editor.editing
          ? "lg:grid-cols-[minmax(0,1fr)_220px_auto] @max-[1120px]/basket:lg:grid-cols-[minmax(0,1fr)_180px_auto]"
          : "@min-[1120px]/basket:grid-cols-[minmax(0,1fr)_220px_auto]",
      )}
    >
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
      <div className={cn("contents", !editor.editing && "*:first:max-lg:col-span-full @max-[1120px]/basket:*:first:col-span-full")}>
        <BasketChainField chain={form.chain} fixed={Boolean(editor.editing)} onChange={editor.setBaseChain} />
      </div>
    </div>
  );
}

/** The rows with their toolbar, or the empty basket. On a desktop it scrolls on its own and the toolbar stays at its top. */
function Ledger({ editor }: { editor: BasketEditor }) {
  const add = useAddToBasket(editor);
  return (
    <section className="flex min-w-0 flex-col lg:min-h-0 lg:overflow-y-auto lg:pb-4" aria-labelledby="b-alloc">
      {editor.rows.length === 0 ? (
        <EmptyBasket add={add} />
      ) : (
        <>
          <BasketToolbar editor={editor} add={add} className="bg-popover lg:sticky lg:top-0 lg:z-20" />
          <BasketRows editor={editor} />
        </>
      )}
      {add.dialogs}
    </section>
  );
}

/** Why Save is off, next to it: a basket with nothing to buy, or a row without a share. */
function saveReason(editor: BasketEditor, t: Translate): string | null {
  if (editor.rows.length === 0) return t("baskets.dialog.addOne");
  return editor.ready ? null : t("baskets.dialog.saveNeedsShares");
}

function Editor({ target, sectors, onClose }: { target: BasketTarget; sectors: string[]; onClose: () => void }) {
  const t = useT();
  const editor = useBasketEditor(target, onClose);
  const { editing, draft, ready } = editor;
  /** Discard the draft: on its own ("discard"), or because the window closes and no draft could be kept ("close"). */
  const [askDiscard, setAskDiscard] = useState<"discard" | "close" | null>(null);
  // A kept draft survives closing: only an edit the browser could not keep asks first.
  const requestClose = () => (draft.atRisk ? setAskDiscard("close") : onClose());
  /** The window has room for the rail beside the rows; under that it follows them, and the total stays in view over them. */
  const beside = useMediaQuery("(min-width: 1024px)");
  const reason = saveReason(editor, t);

  return (
    <BuyContext value={editor.buySize}>
      <Modal
        open
        onOpenChange={(o) => !o && requestClose()}
        size="xl"
        figure={<Mascot mood={writingMood(editor.form.name)} live="once" className="size-12" />}
        title={<span className="text-lg font-semibold">{editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}</span>}
        description={<span className="sr-only">{t("baskets.dialog.description")}</span>}
        headerAside={<DraftHeader editor={editor} />}
        // The window is the container the fields, the toolbar and the rows measure themselves against (`@…/basket`).
        contentClassName="@container/basket sm:max-w-[min(80rem,calc(100%-2rem))]"
        headerClassName="gap-0 border-b-0 sm:pt-[18px] sm:pr-14 sm:pb-2.5 sm:pl-20"
        // On a desktop the body holds still: the rows scroll in their pane, the rail in its own.
        bodyClassName="p-4 sm:px-6 sm:pt-0 lg:flex lg:flex-col lg:overflow-hidden lg:pb-0"
        footerClassName="flex-row flex-wrap justify-end gap-2 bg-popover sm:px-6 max-sm:*:data-[control=button]:w-auto"
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-col gap-1 text-sm empty:hidden max-sm:basis-full sm:flex-1" aria-live="polite">
              {editor.error && <SaveProblem message={editor.error} about={editor.errorAbout} atRisk={draft.atRisk} />}
              {reason && (
                <p id="b-save-reason" className="text-muted-foreground">
                  {reason}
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
            <Button onClick={() => void editor.submit()} loading={editor.saving} disabled={!ready} aria-describedby={reason ? "b-save-reason" : undefined}>
              {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
            </Button>
          </>
        }
      >
        <div ref={editor.bodyRef} className="flex flex-col gap-4 lg:min-h-0 lg:flex-1">
          <DraftNotice
            state={draft.state === "restored" ? null : draft.state}
            hasSaved={Boolean(editing)}
            onUse={draft.restore}
            onDiscard={draft.discard}
            onKeepMine={draft.keepMine}
            onTakeOther={draft.takeOther}
            className="shrink-0"
          />
          <BasketFields editor={editor} sectors={sectors} />
          {!beside && editor.rows.length > 0 && (
            <div className="sticky top-0 z-20 -mx-4 -my-2 bg-popover px-4 py-2 sm:-mx-6 sm:px-6">
              <BasketTotal editor={editor} />
            </div>
          )}
          <div className="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_312px] lg:grid-rows-[minmax(0,1fr)] lg:gap-5 @max-[1120px]/basket:lg:grid-cols-[minmax(0,1fr)_264px] @max-[1120px]/basket:lg:gap-4">
            <Ledger editor={editor} />
            <div className="flex min-w-0 flex-col lg:min-h-0 lg:pb-4">
              <BasketRail editor={editor} total={beside} className="lg:min-h-0 lg:overflow-y-auto" />
            </div>
          </div>
        </div>
      </Modal>
      {editor.secondChainDialog}
      <ConfirmDialog
        open={askDiscard !== null}
        onOpenChange={(o) => !o && setAskDiscard(null)}
        figure="shrug"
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
