import { type ReactNode, type RefObject, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CASH,
  MAX_BASKET_ITEMS,
  type Basket,
  type ChainKey,
  type LiquidityAdvice,
  type PlacementOption,
  type PlacementRequest,
  type Token,
} from "@diversify/shared";
import type { PickerTokenRef } from "@/components/common/token-picker-model";
import type { BuySize } from "@/hooks/buy-context";
import type { DraftStatus } from "@/hooks/use-form-draft";
import { type LiquidityToken, useLiquidity } from "@/hooks/use-liquidity";
import { useStrategies } from "@/hooks/use-strategies";
import { useTokenLookups } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import type { ApiError } from "@/lib/api";
import type { DraftNoticeState } from "@/lib/drafts";
import { useT } from "@/lib/i18n";
import { addTokens } from "./add-tokens";
import { typicalSliceUsd } from "./asset-catalog-model";
import { orderedEntries, releasedPins, weightSummary, type BasketForm, type BasketTarget } from "./basket-form";
import { DEFAULT_BATCH_USD, parseBatch, rowAdvice, rowTokens, usesBasket } from "./basket-liquidity";
import { notRecommendedText } from "./row-placement";
import { useBasketDeposit } from "./use-basket-deposit";
import { useBasketDraft } from "./use-basket-draft";
import { useBasketSave } from "./use-basket-save";
import { useTypicalBatchUsd } from "./use-typical-batch";
import {
  addAlternative,
  addRow,
  isComplete,
  removeAlternative,
  removeRow,
  replaceToken,
  rowKey,
  setWeight,
  splitEqually,
  togglePin,
  type WeightRow,
} from "./weight-math";

/** How many rows a basket holds at most. */
export const MAX_ITEMS = MAX_BASKET_ITEMS;
/** The id of a row's percent box, by the row's index in the form: what `focusRow` and a label point at. */
export const weightInputId = (i: number) => `b-w-${i}`;

/** What the basket's tokens are and cost, read from the server; nothing here is part of what Save sends. */
export interface BasketReadings {
  /** The lookups of every token and alternative: `tokens` that answered, `failed` that didn't, `retry`. */
  lookups: ReturnType<typeof useTokenLookups>;
  /** The typical batch: `text` as shown in its field, `usd` when it is a number (else null), `set` on typing. Not saved. */
  batch: { text: string; usd: number | null; set: (text: string) => void };
  /** The batch every figure is counted at: the typed one, or the default while the field holds no number. */
  batchUsd: number;
  /** One buy size for every picker (`BuyContext`): an even share of the batch, with fees as the buying strategy pays them. */
  buySize: BuySize;
  /** The tokens whose liquidity is looked at, each at its share of the batch; empty for a basket with nothing to measure. */
  looked: LiquidityToken[];
  /** Liquidity profiles: `profileOf(chain, address)`, `loading`, `failed`, `retry`. */
  liquidity: ReturnType<typeof useLiquidity>;
  /** One piece of liquidity advice per row at most, by `rowKey(row)`; empty while the batch is not a number. */
  advice: Map<string, LiquidityAdvice>;
  /** Where this basket's money lands when its strategies agree on one coin; placement counts moving it from there. */
  deposit: PlacementRequest["deposit"];
}

/** Everything the basket editor's window knows and can do. The shell and the rows read the same one. */
export interface BasketEditor extends BasketReadings {
  /** The saved basket being edited; undefined for a new one and for a duplicate. */
  editing: Basket | undefined;
  /** Name, base chain, sector, description and rows as edited: what the draft keeps and Save sends. */
  form: BasketForm;
  /** Change the name, sector or description. */
  patch: (p: Partial<Pick<BasketForm, "name" | "sector" | "description">>) => void;
  /** Change a new basket's base chain: rows keep their shares and lose their tokens. */
  setBaseChain: (chain: ChainKey) => void;

  /** `form.rows`: every row in the form's own order; a row's index here is its `i` everywhere below. */
  rows: WeightRow[];
  /** The rows in the order shown (the stablecoin share last), each with its index `i` in `rows`. */
  entries: { row: WeightRow; i: number }[];
  /** Total, pinned share, how many rows are pinned and how many stand at 0%, in basis points and counts. */
  summary: ReturnType<typeof weightSummary>;
  /** The weights add up to 100% and every row has a share: Save may be pressed. */
  ready: boolean;
  /** The basket holds as many rows as it may. */
  full: boolean;
  /** Some row is on a chain other than the basket's own. */
  multi: boolean;
  /** The names of pinned rows the last edit took a share from. */
  released: string[];
  /** The chain a row's token is on: its own when it names one, else the basket's. */
  chainOf: (row: Pick<WeightRow, "chain">) => ChainKey;
  /** What is known of a row's token; undefined while it loads, for an empty row and for the stablecoin share. */
  metaOf: (row: WeightRow) => Token | undefined;
  /** What a row is called: "Stablecoins", the token's symbol, or "Row 3" until it is known. */
  nameOf: (row: WeightRow, i: number) => string;
  /** What one buy of a row is in dollars: its share of the batch, an even share while it has none. */
  buyUsdOf: (row: WeightRow) => number;

  /** The row pointed at or being edited, by its place in `entries`: the bar tints its segment, the list its line. */
  active: number | null;
  /** Say which row is pointed at (a place in `entries`), or null for none. */
  setActive: (pos: number | null) => void;
  /** Scroll to the percent box of the row at this place in `entries` and focus it. */
  focusRow: (pos: number) => void;

  /** Set a row's weight in basis points; the free rows make room. */
  setWeight: (i: number, bps: number) => void;
  /** Pin a row's share, or let it go. */
  togglePin: (i: number) => void;
  /** Take a row out; the others share what it had. */
  remove: (i: number) => void;
  /** Put a token in a row. On another chain it replaces the token and its alternatives together. */
  pick: (i: number, token: PickerTokenRef) => void;
  /** Move a row to another chain. An empty row moves at once (true); one with a token needs a token picked there first (false). */
  chooseChain: (i: number, chain: ChainKey) => boolean;
  /** Add an alternative to a row; a refused one (listed already, or the row is full) is said in a toast. */
  addAlternative: (i: number, token: string) => void;
  /** Take an alternative off a row. */
  removeAlternative: (i: number, token: string) => void;

  /** Add what the token picker returned, each as a row of its own. */
  addPicked: (tokens: PickerTokenRef[]) => void;
  /** Add an option of the asset finder and say so; one the engine doesn't recommend is said with its reason. */
  addFound: (option: PlacementOption) => void;
  /** Add the stablecoin share. */
  addCash: () => void;
  /** Split the weights equally; every pin is let go. Ask first when `summary.pinnedRows > 0`. */
  split: () => void;

  /** Why the last save was refused; null when nothing was. Rows without a token and a missing name are then invalid. */
  error: string | null;
  /** The strategies a refused save comes from; read only while there is an error. */
  errorAbout: ApiError["about"];
  /** The save is on its way. */
  saving: boolean;
  /** Check, ask about a second chain, save, toast, close. Does nothing while `ready` is false or a save is on its way. */
  submit: () => Promise<void>;
  /** Goes on the element that holds every field: a refused save scrolls to the `aria-invalid` one inside it. */
  bodyRef: RefObject<HTMLDivElement | null>;
  /** The second-chain question a save may ask; rendered once, next to the window. */
  secondChainDialog: ReactNode;

  /** The draft this browser keeps of the form. */
  draft: {
    /** The form differs from the saved basket (or from the empty form). */
    dirty: boolean;
    /** An edit the browser could not keep: closing would lose it. */
    atRisk: boolean;
    /** Which notice to show: restored, found, stale, conflict (another tab's), failed; null for none. */
    state: DraftNoticeState | null;
    /** Where the autosave is: idle, saving, saved, failed, conflict. */
    status: DraftStatus;
    /** Fill the form from the draft found on opening. */
    restore: () => void;
    /** Fill the form from the draft another tab wrote. */
    takeOther: () => void;
    /** Keep this tab's edit over the other tab's. */
    keepMine: () => void;
    /** Back to the saved basket (or the empty form): the draft is deleted, the server is not touched. */
    discard: () => void;
  };
}

/** The token facts and costs of the rows as they are now. */
function useBasketReadings(editing: Basket | undefined, form: BasketForm): BasketReadings {
  const { chain, rows } = form;
  const strategies = useStrategies();
  const [batchText, setBatchText] = useState<string | null>(null);
  const lookups = useTokenLookups(
    rows.flatMap((r) => (r.token && r.token !== CASH ? [r.token, ...(r.alternatives ?? [])].map((address) => ({ chain: r.chain ?? chain, address })) : [])),
  );
  const defaultBatch = String(useTypicalBatchUsd(editing?.id));
  const usd = parseBatch(batchText ?? defaultBatch);
  const batchUsd = usd ?? DEFAULT_BATCH_USD;
  // One buy size on every screen: a row's share of the batch, and an even share for a token not weighed yet. Fees are counted as the
  // strategy that buys this basket pays them.
  const buyer = (strategies.data ?? []).find((s) => editing && usesBasket(s, editing.id))?.id;
  // Each token's liquidity at its share of the batch; looking measures it, and the advice waits for a batch that is a number.
  const looked = rowTokens(chain, rows, batchUsd);
  const liquidity = useLiquidity(looked);
  return {
    lookups,
    batch: { text: batchText ?? defaultBatch, usd, set: setBatchText },
    batchUsd,
    buySize: { buyUsd: typicalSliceUsd(batchUsd, rows.length), strategyId: buyer },
    looked,
    liquidity,
    advice: rowAdvice(rows, (token, on) => liquidity.profileOf(on ?? chain, token), usd),
    deposit: useBasketDeposit(editing?.id, chain),
  };
}

/** The edits of the rows and of the base chain. `touch` runs before each: an edit answers the draft question and clears a refusal. */
function useRowEdits(form: BasketForm, setForm: (next: (form: BasketForm) => BasketForm) => void, touch: () => void) {
  const t = useT();
  const { chain, rows } = form;
  const [released, setReleased] = useState<string[]>([]);
  const editRows = (next: (rows: WeightRow[]) => WeightRow[]) => {
    touch();
    const after = next(rows);
    setReleased(releasedPins(rows, after));
    setForm((f) => ({ ...f, rows: after }));
  };
  /** Picking a token on a different chain replaces the row's token and its same-chain alternatives together. */
  const pick = (index: number, token: PickerTokenRef) =>
    editRows((current) => {
      const row = current[index];
      if (!row) return current;
      if ((row.chain ?? chain) === token.chain) return replaceToken(current, index, token.address);
      return current.map((item, i) =>
        i === index ? { token: token.address, bps: item.bps, pinned: item.pinned, ...(token.chain !== chain && { chain: token.chain }) } : item,
      );
    });
  const addOn = (current: WeightRow[], token: { chain: ChainKey; address: string }) =>
    addTokens(current, [token.address], token.chain === chain ? undefined : token.chain);
  return {
    /** Keys of the pinned rows the last edit took a share from. */
    released,
    clearReleased: () => setReleased([]),
    /** Tokens belong to one chain: on another chain the rows keep their shares and lose their tokens. */
    setBaseChain: (next: ChainKey) => {
      if (next === chain) return;
      touch();
      setReleased([]);
      setForm((f) => ({ ...f, chain: next, rows: f.rows.map((x) => (x.token === CASH ? x : { token: "", bps: x.bps, pinned: x.pinned })) }));
    },
    setWeight: (i: number, bps: number) => editRows((r) => setWeight(r, i, bps)),
    togglePin: (i: number) => editRows((r) => togglePin(r, i)),
    remove: (i: number) => editRows((r) => removeRow(r, i)),
    pick,
    chooseChain: (i: number, next: ChainKey) => {
      const row = rows[i];
      if (!row || row.token) return false;
      pick(i, { chain: next, address: "" });
      return true;
    },
    addAlternative: (i: number, token: string) => {
      const next = addAlternative(rows, i, token);
      if (next) editRows(() => next);
      else toast.error(t("baskets.dialog.alternativeRefused"));
    },
    removeAlternative: (i: number, token: string) => editRows((r) => removeAlternative(r, i, token)),
    addPicked: (tokens: PickerTokenRef[]) => editRows((current) => tokens.reduce(addOn, current)),
    addFound: (option: PlacementOption) => {
      editRows((r) => addOn(r, option));
      const added = t("baskets.dialog.foundAdded", { name: option.symbol, chain: chainShortName(option.chain) });
      if (option.recommended) toast.success(added);
      else toast.warning(added, { description: notRecommendedText(option, t) });
    },
    addCash: () => editRows((r) => addRow(r, CASH)),
    split: () => editRows(splitEqually),
  };
}

/** The state and the handlers of the basket editor: one per open window. `onClose` runs after a save that went through. */
export function useBasketEditor(target: BasketTarget, onClose: () => void): BasketEditor {
  const t = useT();
  const editing = target.basket;
  const draft = useBasketDraft(target);
  const { form, setForm } = draft;
  const { chain, rows } = form;
  const [active, setActive] = useState<number | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const readings = useBasketReadings(editing, form);
  const known = readings.lookups.tokens;
  const entries = orderedEntries(rows);
  // The weights always add up to 100%; a row pushed down to 0% still needs a share before Save.
  const ready = isComplete(rows);

  /** After a refused Save, bring the field at fault into view, even far down a long basket. */
  const focusProblem = () =>
    window.setTimeout(() => {
      const el = bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    }, 50);
  const save = useBasketSave({ editing, form, ready, onProblem: focusProblem, onSaved: draft.clear, onClose });
  /** Any edit answers the draft question: the new edit becomes the draft. */
  const touch = () => {
    draft.answer();
    save.clearError();
  };
  const { released, clearReleased, ...edits } = useRowEdits(form, setForm, touch);

  const chainOf = (row: Pick<WeightRow, "chain">): ChainKey => row.chain ?? chain;
  const metaOf = (row: WeightRow): Token | undefined => known.find((k) => k.chain === chainOf(row) && k.address.toLowerCase() === row.token.toLowerCase());
  const nameOf = (row: WeightRow, i: number) =>
    row.token === CASH ? t("baskets.bar.stablecoins") : (metaOf(row)?.symbol ?? t("baskets.dialog.rowN", { n: i + 1 }));
  /** A form filled anew (a draft taken, or thrown away) starts without marks of the edits before it. */
  const unmark = () => {
    clearReleased();
    save.clearError();
  };

  return {
    ...readings,
    ...edits,
    editing,
    form,
    patch: (p) => {
      touch();
      setForm((f) => ({ ...f, ...p }));
    },
    rows,
    entries,
    summary: weightSummary(rows),
    ready,
    full: rows.length >= MAX_ITEMS,
    multi: rows.some((r) => r.chain),
    released: released.map((key) => {
      const i = rows.findIndex((r) => rowKey(r) === key);
      return i < 0 ? key : nameOf(rows[i]!, i);
    }),
    chainOf,
    metaOf,
    nameOf,
    buyUsdOf: (row) => (row.bps > 0 ? (readings.batchUsd * row.bps) / 10_000 : readings.buySize.buyUsd),
    active,
    setActive,
    focusRow: (pos) => {
      const entry = entries[pos];
      if (!entry) return;
      const el = document.getElementById(weightInputId(entry.i));
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    },
    error: save.error,
    errorAbout: save.errorAbout,
    saving: save.saving,
    submit: save.submit,
    bodyRef,
    secondChainDialog: save.dialog,
    draft: {
      dirty: draft.dirty,
      atRisk: draft.atRisk,
      state: draft.state,
      status: draft.status,
      restore: () => {
        if (draft.restore()) unmark();
      },
      takeOther: () => {
        if (draft.takeOther()) unmark();
      },
      keepMine: draft.keepMine,
      discard: () => {
        draft.discard();
        unmark();
      },
    },
  };
}
