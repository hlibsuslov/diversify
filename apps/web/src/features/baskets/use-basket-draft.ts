import { useMemo, useState } from "react";
import { loadDraft, useDraftAutosave, useDraftScope, type DraftStatus } from "@/hooks/use-form-draft";
import { draftNoticeState, NEW_BASE, stableJson, type DraftNoticeState } from "@/lib/drafts";
import { basketBase, initialForm, sanitizeBasketDraft, type BasketForm, type BasketTarget } from "./basket-form";
import { copyBasketForm } from "./duplicate";

/** The editor's form and the draft this browser keeps of it. */
export interface BasketDraft {
  /** The form as it is now. */
  form: BasketForm;
  /** Change the form; every edit goes through here. */
  setForm: (next: (form: BasketForm) => BasketForm) => void;
  /** The form differs from the saved basket (or from the empty form). */
  dirty: boolean;
  /** An edit the browser could not keep: closing would lose it. */
  atRisk: boolean;
  /** Which notice the window shows: restored, found, stale, another tab's, couldn't keep; null for none. */
  state: DraftNoticeState | null;
  /** Where the autosave is: idle, saving, saved, failed, conflict. */
  status: DraftStatus;
  /** An older draft waits for an answer; any edit is one (the edit becomes the draft). */
  answer: () => void;
  /** Fill the form from the draft found on opening. False when there was none. */
  restore: () => boolean;
  /** Fill the form from the draft another tab wrote. False when it can't be read. */
  takeOther: () => boolean;
  /** Keep this tab's edit over the other tab's. */
  keepMine: () => void;
  /** Back to the saved basket (or the empty form): the draft is deleted, the server is not touched. */
  discard: () => void;
  /** Delete the draft after a save that went through. */
  clear: () => void;
}

/**
 * An unsaved draft of this basket (or of a new one) left in this browser. It refills the form on its own only when it was made
 * from the version saved now and the editor did not open with a token of its own; otherwise the person is asked first.
 */
export function useBasketDraft(target: BasketTarget): BasketDraft {
  const editing = target.basket;
  const copy = target.copy;
  // A duplicate keeps its own draft, so it never takes the place of an unfinished new basket, or of another duplicate.
  const id = editing?.id ?? (copy ? `copy-${copy.of.id}` : "new");
  const base = editing ? basketBase(editing) : copy ? `copy:${basketBase(copy.of)}` : NEW_BASE;
  const initial = useMemo(() => (copy ? copyBasketForm(copy.of, copy.name) : initialForm(editing, target.seed)), [editing, copy, target.seed]);

  const scope = useDraftScope();
  const [stored] = useState(() => loadDraft(scope, "basket", id, sanitizeBasketDraft));
  const autoRestore = stored !== null && stored.base === base && !(target.seed && !editing);
  const [offer, setOffer] = useState<"stale" | "found" | null>(stored && !autoRestore ? (editing ? "stale" : "found") : null);
  const [restored, setRestored] = useState(autoRestore);
  /** A saved basket's chain never changes, whatever a draft says. */
  const fromStored = (values: BasketForm): BasketForm => (editing ? { ...values, chain: editing.chain } : values);
  const [form, setForm] = useState<BasketForm>(() => (autoRestore && stored ? fromStored(stored.values) : initial));

  const dirty = stableJson(form) !== stableJson(initial);
  const autosave = useDraftAutosave({ scope, kind: "basket", id, base, values: form, dirty, paused: offer !== null, restored: autoRestore ? stored : null });
  const fill = (values: BasketForm) => {
    setForm(fromStored(values));
    setRestored(true);
  };

  return {
    form,
    setForm,
    dirty,
    atRisk: dirty && (autosave.status === "failed" || autosave.status === "conflict"),
    state: draftNoticeState(offer, restored && dirty, autosave.status),
    status: autosave.status,
    answer: () => {
      if (offer) setOffer(null);
    },
    restore: () => {
      if (stored) fill(stored.values);
      setOffer(null);
      return stored !== null;
    },
    takeOther: () => {
      const other = autosave.takeOther(sanitizeBasketDraft);
      if (other) fill(other.values);
      return other !== null;
    },
    keepMine: autosave.keepMine,
    discard: () => {
      autosave.clear();
      setForm(initial);
      setRestored(false);
      setOffer(null);
    },
    clear: autosave.clear,
  };
}
