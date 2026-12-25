import { useMemo, useRef, useState } from "react";
import { CheckCircle2Icon, CircleDollarSignIcon, HistoryIcon, PlusIcon, SearchIcon, SplitIcon } from "lucide-react";
import { toast } from "sonner";
import {
  BasketInput,
  CASH,
  CHAINS,
  MAX_ALTERNATIVES,
  TRUSTED_RANK_MAX,
  WRAPPED_NATIVE,
  type Basket,
  type ChainKey,
  type PlacementOption,
  type Token,
  MAX_BASKET_ITEMS,
} from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DraftNotice, DraftStatusLine } from "@/components/common/draft-notice";
import { LiquidityChip } from "@/components/common/liquidity-chip";
import { Modal } from "@/components/common/modal";
import { TokenPicker } from "@/components/common/token-picker";
import { AssetPicker } from "@/components/common/asset-picker";
import type { PickerTokenRef } from "@/components/common/token-picker-model";
import { BasketChainField } from "./basket-chain-field";
import { RetryLine } from "@/components/common/states";
import { StockBadges } from "@/components/common/stock-badges";
import { useBaskets, useSaveBasket } from "@/hooks/use-baskets";
import { useStrategies } from "@/hooks/use-strategies";
import { gainsChain } from "@/features/strategies/lane-model";
import { type AfterSave, useSecondChain } from "@/features/strategies/second-chain";
import { loadDraft, useDraftAutosave, useDraftScope } from "@/hooks/use-form-draft";
import { BuyContext } from "@/hooks/buy-context";
import { useLiquidity } from "@/hooks/use-liquidity";
import { useTokenLookups } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { ApiError } from "@/lib/api";
import { draftNoticeState, NEW_BASE, stableJson } from "@/lib/drafts";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { isStock } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { addTokens, roomFor } from "./add-tokens";
import { typicalSliceUsd } from "./asset-catalog-model";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { BasketByChain } from "./basket-by-chain";
import { BasketEffect } from "./basket-effect";
import { batchLimit, DEFAULT_BATCH_USD, parseBatch, rowAdvice, rowTokens, usesBasket } from "./basket-liquidity";
import { copyBasketForm } from "./duplicate";
import { BasketPlaces } from "./basket-places";
import { SaveProblem } from "./save-problem";
import { SameCompany } from "./same-company";
import { useBasketDeposit } from "./use-basket-deposit";
import {
  basketBase,
  basketPayload,
  initialForm,
  orderedEntries,
  releasedPins,
  sanitizeBasketDraft,
  weightSummary,
  type BasketForm,
  type BasketSeed,
} from "./basket-form";
import {
  Alternatives,
  IssuerFallbacks,
  LiquidityAdviceLine,
  PinButton,
  RowChainField,
  RowMenu,
  WEIGHT_COLUMNS,
  WeightInput,
  WeightRowLayout,
} from "./basket-rows";
import { notRecommendedText, RowPlacement } from "./row-placement";
import { useTypicalBatchUsd } from "./use-typical-batch";
import { BasketNotes } from "./basket-notes";
import { allocationColor, WeightBar } from "./weight-bar";
import {
  addAlternative,
  addRow,
  isComplete,
  listedOn,
  removeAlternative,
  removeRow,
  replaceToken,
  rowKey,
  setWeight,
  splitEqually,
  TOTAL,
  togglePin,
  type WeightRow,
} from "./weight-math";

export interface BasketTarget {
  basket?: Basket;
  seed?: BasketSeed;
  /** Duplicate: a new basket filled with `of`'s contents. */
  copy?: { of: Basket; name: string };
}

const MAX_ITEMS = MAX_BASKET_ITEMS;
/** From this many rows the list tightens up so a long basket still fits on a screen or two. */
const LONG_BASKET = 8;
const LABEL = "text-sm font-normal text-muted-foreground";
const weightInputId = (i: number) => `b-w-${i}`;

export function BasketDialog({ target, sectors, onClose }: { target: BasketTarget | null; sectors: string[]; onClose: () => void }) {
  return target ? (
    <Editor key={target.basket?.id ?? (target.copy ? `copy-${target.copy.of.id}` : "new")} target={target} sectors={sectors} onClose={onClose} />
  ) : null;
}

function Editor({ target, sectors, onClose }: { target: BasketTarget; sectors: string[]; onClose: () => void }) {
  const t = useT();
  const editing = target.basket;
  const copy = target.copy;
  // A duplicate keeps its own draft, so it never takes the place of an unfinished new basket, or of another duplicate.
  const newId = copy ? `copy-${copy.of.id}` : "new";
  const newBase = copy ? `copy:${basketBase(copy.of)}` : NEW_BASE;
  const initial = useMemo(() => (copy ? copyBasketForm(copy.of, copy.name) : initialForm(editing, target.seed)), [editing, copy, target.seed]);

  // An unsaved draft of this basket (or of a new one) left in this browser. It refills the form on its own only when it was made
  // from the version saved now and the editor did not open with a token of its own; otherwise the person is asked first.
  const scope = useDraftScope();
  const [stored] = useState(() => loadDraft(scope, "basket", editing?.id ?? newId, sanitizeBasketDraft));
  const autoRestore = stored !== null && stored.base === (editing ? basketBase(editing) : newBase) && !(target.seed && !editing);
  const [offer, setOffer] = useState<"stale" | "found" | null>(stored && !autoRestore ? (editing ? "stale" : "found") : null);
  const [restored, setRestored] = useState(autoRestore);
  /** A saved basket's chain never changes, whatever a draft says. */
  const fromStored = (values: BasketForm): BasketForm => (editing ? { ...values, chain: editing.chain } : values);
  const [form, setForm] = useState<BasketForm>(() => (autoRestore && stored ? fromStored(stored.values) : initial));
  const { name, chain, sector, description, rows } = form;

  const [error, setError] = useState<string | null>(null);
  /** The strategies a refused save comes from; read only while there is an error. */
  const [errorAbout, setErrorAbout] = useState<ApiError["about"]>(null);
  /** Pinned rows the last edit had to take a share from: named in the summary so a pinned weight never moves silently. */
  const [released, setReleased] = useState<string[]>([]);
  /** The row pointed at or being edited, by its place in the list: the bar highlights its segment. */
  const [active, setActive] = useState<number | null>(null);
  const [askSplit, setAskSplit] = useState(false);
  /** Discard the draft: on its own ("discard"), or because the window closes and no draft could be kept ("close"). */
  const [askDiscard, setAskDiscard] = useState<"discard" | "close" | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickingRow, setPickingRow] = useState<{ index: number; chain: ChainKey } | null>(null);
  /** The asset finder, opened from the basket: it can add a token of any chain. */
  const [finding, setFinding] = useState(false);
  /** The row an alternative is being picked for. */
  const [pickingAlternative, setPickingAlternative] = useState<number | null>(null);
  /** The typical batch as typed; null until it is touched, when it is the strategies' own (or $100). Not part of the basket. */
  const [batchText, setBatchText] = useState<string | null>(null);
  /** The rows as edited, or grouped by the engine's chain (read-only; only for a basket that spans chains). */
  const [view, setView] = useState<"list" | "chain">("list");
  const bodyRef = useRef<HTMLDivElement>(null);
  const save = useSaveBasket();
  const baskets = useBaskets();
  const strategies = useStrategies();
  const secondChain = useSecondChain();

  const dirty = stableJson(form) !== stableJson(initial);
  const autosave = useDraftAutosave({
    scope,
    kind: "basket",
    id: editing?.id ?? newId,
    base: editing ? basketBase(editing) : newBase,
    values: form,
    dirty,
    paused: offer !== null,
    restored: autoRestore ? stored : null,
  });
  const atRisk = dirty && (autosave.status === "failed" || autosave.status === "conflict");
  const draftState = draftNoticeState(offer, restored && dirty, autosave.status);

  /** The chain a row's token is on: its own when it names one, else the basket's. */
  const chainOf = (row: Pick<WeightRow, "chain">): ChainKey => row.chain ?? chain;
  const lookups = useTokenLookups(
    rows.flatMap((r) => (r.token && r.token !== CASH ? [r.token, ...(r.alternatives ?? [])].map((address) => ({ chain: chainOf(r), address })) : [])),
  );
  const known = lookups.tokens;
  const byAddressOn = (on: ChainKey) => new Map(known.filter((k) => k.chain === on).map((k) => [k.address.toLowerCase(), k]));
  const includedNetworks = [...new Set(rows.filter((row) => row.token !== CASH).map(chainOf))];
  const metaOf = (row: WeightRow): Token | undefined => known.find((k) => k.chain === chainOf(row) && k.address.toLowerCase() === row.token.toLowerCase());
  /** A basket with a token on another chain: every row then says which chain it is on, and why. */
  const multi = rows.some((r) => r.chain);
  const byChain = multi && view === "chain";
  const defaultBatch = String(useTypicalBatchUsd(editing?.id));
  const batch = parseBatch(batchText ?? defaultBatch);
  const batchUsd = batch ?? DEFAULT_BATCH_USD;
  // One buy size on every screen: a row's share of the batch, and an even share for a token not weighed yet. Fees are counted as the
  // strategy that buys this basket pays them.
  const buyer = (strategies.data ?? []).find((s) => editing && usesBasket(s, editing.id))?.id;
  const buySize = { buyUsd: typicalSliceUsd(batchUsd, rows.length), strategyId: buyer };
  const rowBuyUsd = (row: WeightRow) => (row.bps > 0 ? (batchUsd * row.bps) / 10_000 : buySize.buyUsd);
  // Each token's liquidity at its share of the batch; looking measures it, and the advice waits for a batch that is a number.
  const looked = rowTokens(chain, rows, batchUsd);
  const liquidity = useLiquidity(looked);
  const advice = rowAdvice(rows, (token, on) => liquidity.profileOf(on ?? chain, token), batch);
  const deposit = useBasketDeposit(editing?.id, chain);
  // Test chains have no market-cap ranking, so nothing there counts as unranked.
  const rankedOn = (on: ChainKey) => !CHAINS[on].testnet;

  const entries = orderedEntries(rows);
  const cashEntry = entries.find((e) => e.row.token === CASH);
  const full = rows.length >= MAX_ITEMS;
  const long = rows.length > LONG_BASKET;
  const summary = weightSummary(rows);

  // The weights always add up to 100%; a row pushed down to 0% still needs a share before Save.
  const ready = isComplete(rows);

  const rowName = (row: WeightRow, i: number) =>
    row.token === CASH ? t("baskets.bar.stablecoins") : (metaOf(row)?.symbol ?? t("baskets.dialog.rowN", { n: i + 1 }));

  /** Any edit answers the draft question: the new edit becomes the draft. */
  const touch = () => {
    if (offer) setOffer(null);
    setError(null);
  };
  const patch = (p: Partial<BasketForm>) => {
    touch();
    setForm((f) => ({ ...f, ...p }));
  };
  const editRows = (next: (rows: WeightRow[]) => WeightRow[]) => {
    touch();
    const after = next(rows);
    setReleased(releasedPins(rows, after));
    setForm((f) => ({ ...f, rows: after }));
  };

  const pickAlternative = (asset: string) => {
    const i = pickingAlternative;
    setPickingAlternative(null);
    if (i === null) return;
    const next = addAlternative(rows, i, asset);
    if (next) editRows(() => next);
    else toast.error(t("baskets.dialog.alternativeRefused"));
  };

  /** Fill the form from a stored draft (the person chose it, or picked the other tab's). */
  const fillFrom = (values: BasketForm) => {
    setForm(fromStored(values));
    setReleased([]);
    setRestored(true);
    setError(null);
  };

  /** Back to the saved basket (or the empty form): the draft is deleted, the server is not touched. */
  const discard = () => {
    autosave.clear();
    setForm(initial);
    setReleased([]);
    setRestored(false);
    setOffer(null);
    setError(null);
  };

  // A kept draft survives closing: only an edit the browser could not keep asks first.
  const requestClose = () => (atRisk ? setAskDiscard("close") : onClose());

  /** After a refused Save, bring the field at fault into view, even far down a long basket. */
  const focusProblem = () =>
    window.setTimeout(() => {
      const el = bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    }, 50);

  /** A second press while a save is on its way sends nothing (the button only disables on the next render). */
  const submitting = useRef(false);
  async function submit() {
    if (!ready || submitting.current) return;
    setError(null);
    const fail = (message: string) => {
      setError(message);
      setErrorAbout(null);
      focusProblem();
    };
    if (rows.some((r) => !r.token)) return fail(t("baskets.dialog.chooseEveryRow"));
    if (rows.every((r) => r.token === CASH)) return fail(t("baskets.dialog.addOne"));
    if (!name.trim()) return fail(t("baskets.dialog.nameNeeded"));
    const parsed = BasketInput.safeParse(basketPayload(form));
    if (!parsed.success) return fail(serverText(parsed.error.issues[0]?.message) ?? t("strategies.errors.checkForm"));
    submitting.current = true;
    try {
      let after: AfterSave | null = null;
      if (editing) {
        const changed = { ...editing, ...parsed.data } as Basket;
        // Read afresh: without both lists a second chain would go unnoticed and nobody would be asked.
        const [{ data: all }, { data: list }] = await Promise.all([baskets.refetch({ throwOnError: true }), strategies.refetch({ throwOnError: true })]);
        if (!all || !list) return fail(t("baskets.dialog.saveFailed"));
        const changedAll = all.map((b) => (b.id === editing.id ? changed : b));
        const gaining = list.filter((s) => gainsChain(s, all, { strategy: s, baskets: changedAll }));
        after = await secondChain.ask(gaining.map((strategy) => ({ strategy, basket: changed })));
        if (!after) return;
      }
      const result = await save.mutateAsync({ id: editing?.id, input: parsed.data });
      await after?.(result);
      // Applied: the draft is done with. A failed save keeps it.
      autosave.clear();
      toast.success(editing ? t("baskets.dialog.updated") : t("baskets.dialog.created"), { description: parsed.data.name });
      if (result.unverified?.length)
        toast.warning(t("baskets.dialog.unverified", { list: result.unverified.map((u) => `${u.symbol} (${chainShortName(u.chain)})`).join(", ") }), {
          description: t("baskets.dialog.unverifiedHint"),
          duration: 20_000,
        });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("baskets.dialog.saveFailed"));
      setErrorAbout(err instanceof ApiError ? err.about : null);
    } finally {
      submitting.current = false;
    }
  }

  const focusRow = (pos: number) => {
    const entry = entries[pos];
    if (!entry) return;
    const el = document.getElementById(weightInputId(entry.i));
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  };

  const releasedNames = released.map((key) => {
    const i = rows.findIndex((r) => rowKey(r) === key);
    return i < 0 ? key : rowName(rows[i]!, i);
  });

  /** Tokens belong to one chain: on another chain the rows keep their shares and lose their tokens. */
  function chooseChain(next: ChainKey) {
    if (next === chain) return;
    touch();
    setReleased([]);
    setForm((f) => ({ ...f, chain: next, rows: f.rows.map((x) => (x.token === CASH ? x : { token: "", bps: x.bps, pinned: x.pinned })) }));
  }

  /** Picking a token on a different chain replaces the row's token and its same-chain alternatives together. */
  const pickRow = (index: number, token: PickerTokenRef) => {
    editRows((current) => {
      const row = current[index];
      if (!row) return current;
      if (chainOf(row) === token.chain) return replaceToken(current, index, token.address);
      return current.map((item, i) =>
        i === index ? { token: token.address, bps: item.bps, pinned: item.pinned, ...(token.chain !== chain && { chain: token.chain }) } : item,
      );
    });
  };

  const chooseRowChain = (index: number, next: ChainKey) => {
    const row = rows[index];
    if (!row) return;
    if (row.token) setPickingRow({ index, chain: next });
    else pickRow(index, { chain: next, address: "" });
  };

  const addPicked = (tokens: PickerTokenRef[]) =>
    editRows((current) => tokens.reduce((next, token) => addTokens(next, [token.address], token.chain === chain ? undefined : token.chain), current));

  /** An option of the asset finder joins the basket; on a chain other than the basket's own, the row names it. */
  const addFound = (option: PlacementOption) => {
    setFinding(false);
    editRows((r) => addTokens(r, [option.address], option.chain === chain ? undefined : option.chain));
    const added = t("baskets.dialog.foundAdded", { name: option.symbol, chain: chainShortName(option.chain) });
    if (option.recommended) toast.success(added);
    else toast.warning(added, { description: notRecommendedText(option, t) });
  };

  return (
    <BuyContext value={buySize}>
      <Modal
        open
        onOpenChange={(o) => !o && requestClose()}
        size="xl"
        title={<span className="text-xl font-semibold">{editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}</span>}
        description={t("baskets.dialog.description")}
        headerAside={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-live="polite">
            {draftState === "restored" && (
              <span className="inline-flex items-center gap-1.5" data-draft="restored" title={editing ? t("drafts.differs") : undefined}>
                <HistoryIcon className="size-4 text-primary" aria-hidden="true" />
                {t("drafts.restored")}
                {editing && <span className="sr-only">{t("drafts.differs")}</span>}
              </span>
            )}
            {dirty &&
              !atRisk &&
              (autosave.status === "saved" ? (
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2Icon className="size-4 text-success" aria-hidden="true" />
                  {t("drafts.saved")}
                </span>
              ) : (
                <DraftStatusLine status={autosave.status} />
              ))}
          </div>
        }
        contentClassName="sm:max-w-6xl"
        headerClassName="border-b-0 sm:px-6 sm:pt-5 sm:pr-14"
        bodyClassName="p-4 sm:px-6 sm:pt-3 sm:pb-5"
        footerClassName="flex-row flex-wrap justify-end gap-2 bg-popover max-sm:*:data-[control=button]:w-auto"
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-col gap-1 text-sm empty:hidden max-sm:basis-full sm:flex-1" aria-live="polite">
              {error && <SaveProblem message={error} about={errorAbout} atRisk={atRisk} />}
              {!ready && (
                <p id="b-save-reason" className="text-muted-foreground">
                  {t("baskets.dialog.saveNeedsShares")}
                </p>
              )}
            </div>
            {dirty && (
              <Button variant="ghost" onClick={() => setAskDiscard("discard")}>
                {t("drafts.discard")}
              </Button>
            )}
            <Button variant="outline" onClick={requestClose}>
              {atRisk ? t("common.cancel") : t("common.close")}
            </Button>
            <Button onClick={() => void submit()} loading={save.isPending} disabled={!ready} aria-describedby={ready ? undefined : "b-save-reason"}>
              {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
            </Button>
          </>
        }
      >
        <div ref={bodyRef}>
          <FieldGroup className="gap-4">
            <DraftNotice
              state={draftState === "restored" ? null : draftState}
              hasSaved={Boolean(editing)}
              onUse={() => {
                if (stored) fillFrom(stored.values);
                setOffer(null);
              }}
              onDiscard={discard}
              onKeepMine={autosave.keepMine}
              onTakeOther={() => {
                const other = autosave.takeOther(sanitizeBasketDraft);
                if (other) fillFrom(other.values);
              }}
            />
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
              <Field className="gap-1.5" data-invalid={Boolean(error && !name.trim()) || undefined}>
                <FieldLabel htmlFor="b-name" className={LABEL}>
                  {t("baskets.dialog.name")}
                </FieldLabel>
                <Input
                  id="b-name"
                  size="xl"
                  value={name}
                  maxLength={60}
                  onChange={(e) => patch({ name: e.target.value })}
                  placeholder={t("baskets.dialog.namePlaceholder")}
                  aria-invalid={Boolean(error && !name.trim()) || undefined}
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
                  value={sector}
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
                value={description}
                maxLength={300}
                onChange={(e) => patch({ description: e.target.value })}
                placeholder={t("baskets.dialog.optional")}
                className="max-h-40 min-h-11"
              />
            </Field>
            <BasketChainField chain={chain} fixed={Boolean(editing)} included={includedNetworks} onChange={chooseChain} />

            <section className="flex flex-col gap-2.5" aria-labelledby="b-alloc" aria-describedby="b-alloc-hint">
              {/* The total stays in view while a long basket scrolls under it. */}
              <div className="sticky top-0 z-10 -mx-4 flex flex-col gap-2 bg-popover px-4 pt-2 pb-1 sm:-mx-6 sm:px-6">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="b-alloc" className="flex items-baseline gap-2 text-base font-semibold">
                    {t("baskets.dialog.weights")}
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">
                      {t("baskets.dialog.itemsOf", { count: rows.length, max: MAX_ITEMS })}
                    </span>
                  </h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-mr-2 text-foreground"
                    onClick={() => (summary.pinnedRows > 0 ? setAskSplit(true) : editRows(splitEqually))}
                    disabled={rows.length < 2}
                  >
                    <SplitIcon data-icon="inline-start" />
                    {t("baskets.dialog.splitEqually")}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:flex-nowrap">
                  <WeightBar
                    className="min-w-0 flex-1"
                    showValues
                    chain={chain}
                    items={entries.map(({ row }) => ({ token: row.token || null, bps: row.bps, ...(row.chain && { chain: row.chain }) }))}
                    legend={false}
                    labels={entries.map(({ row, i }) => rowName(row, i))}
                    activeIndex={active}
                    onSegmentHover={setActive}
                    onSegmentClick={focusRow}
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
                {(summary.pinnedRows > 0 || summary.zeroRows > 0 || releasedNames.length > 0) && (
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums" aria-live="polite">
                    {summary.pinnedRows > 0 && <span>{t("baskets.dialog.pinnedShare", { pct: formatPct(summary.pinned / 100, { digits: 2 }) })}</span>}
                    {summary.zeroRows > 0 && <span className="text-warning">{t.plural("baskets.dialog.zeroRows", summary.zeroRows)}</span>}
                    {releasedNames.length > 0 && <span className="text-foreground">{t("baskets.dialog.unpinned", { list: releasedNames.join(", ") })}</span>}
                  </p>
                )}
              </div>
              {multi && (
                <SegmentedControl size="default" aria-label={t("baskets.byChain.view")} value={view} onValueChange={(v) => setView(v as "list" | "chain")}>
                  <SegmentedControlItem value="list">{t("baskets.byChain.list")}</SegmentedControlItem>
                  <SegmentedControlItem value="chain">{t("baskets.byChain.byChain")}</SegmentedControlItem>
                </SegmentedControl>
              )}
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p id="b-alloc-hint" className="text-xs text-muted-foreground">
                  {byChain ? t("baskets.byChain.engine") : t("baskets.dialog.weightsHint")}
                </p>
                {looked.length > 0 && (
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
                      value={batchText ?? defaultBatch}
                      onChange={(e) => setBatchText(e.target.value)}
                      aria-invalid={batch === null || undefined}
                      aria-describedby="b-batch-hint"
                    />
                    <span id="b-batch-hint" className="sr-only">
                      {t("liquidity.batch.hint")}
                    </span>
                  </div>
                )}
              </div>

              {(liquidity.failed || lookups.failed.length > 0) && (
                <RetryLine
                  text={t("baskets.table.failed")}
                  onRetry={() => {
                    if (liquidity.failed) liquidity.retry();
                    lookups.retry();
                  }}
                />
              )}
              {looked.length > 0 && batch !== null && (
                <BasketPlaces
                  chain={chain}
                  rows={rows}
                  limit={batchLimit(rows, (token, on) => liquidity.profileOf(on ?? chain, token), batch)}
                  nameOf={(row) => rowName(row, rows.indexOf(row))}
                />
              )}

              {byChain && <BasketByChain basketId={editing?.id} chain={chain} rows={rows} rowName={rowName} depositUsd={batchUsd} />}
              {!byChain && (
                <div aria-hidden="true" className={cn("hidden items-center gap-x-2 text-xs text-muted-foreground md:grid", WEIGHT_COLUMNS)}>
                  <span className="pl-5">{t("pickers.dialog.colToken")}</span>
                  <span>{t("pickers.dialog.colNetwork")}</span>
                  <span className="col-span-2">{t("baskets.dialog.weightColumn")}</span>
                </div>
              )}
              {/* Kept mounted under By chain, so a row's open picker or typed weight survives switching views. */}
              <ul hidden={byChain} className={cn("flex flex-col", long ? "gap-1" : "gap-2")}>
                {entries.map(({ row, i }, pos) => {
                  const cash = row.token === CASH;
                  const meta = cash ? undefined : metaOf(row);
                  const name = rowName(row, i);
                  const rowChain = chainOf(row);
                  const wrapped = WRAPPED_NATIVE[rowChain];
                  const heldAsWrapped = wrapped?.address === row.token.toLowerCase();
                  const unranked = Boolean(meta && rankedOn(rowChain) && !isStock(meta) && meta.rank === null);
                  const flags = meta && (isStock(meta) || unranked || isThinLiquidity(meta) || heldAsWrapped) && (
                    <>
                      {isStock(meta) && <StockBadges token={meta} />}
                      {unranked && <Badge variant="warning">{t("pickers.notTop", { n: TRUSTED_RANK_MAX })}</Badge>}
                      {isThinLiquidity(meta) && <span className="text-xs text-warning">{t("pickers.thinLiquidity")}</span>}
                      {heldAsWrapped && wrapped && (
                        <span className="text-xs text-muted-foreground">
                          {t("baskets.dialog.heldAsWrapped", { coin: CHAINS[rowChain].nativeSymbol, wrapped: wrapped.symbol })}
                        </span>
                      )}
                    </>
                  );
                  const alternatives = row.alternatives ?? [];
                  const lookedAt = looked.some((l) => l.chain === rowChain && l.address === row.token);
                  const tip = advice.get(rowKey(row));
                  const placed = !cash && row.token.length >= 20 && !CHAINS[rowChain].testnet;
                  const notes = (placed || lookedAt || flags || alternatives.length > 0) && (
                    <>
                      {placed && (
                        <RowPlacement
                          named={multi}
                          chain={rowChain}
                          token={row.token}
                          buyUsd={rowBuyUsd(row)}
                          deposit={deposit}
                          onUse={(o) => pickRow(i, { chain: o.chain, address: o.address })}
                        />
                      )}
                      {rowChain !== chain && row.token.length >= 20 && (
                        <SameCompany
                          token={{ chain: rowChain, address: row.token }}
                          home={chain}
                          buyUsd={rowBuyUsd(row)}
                          onUse={(o) => pickRow(i, { chain: o.chain, address: o.address })}
                        />
                      )}
                      {lookedAt && <LiquidityChip profile={liquidity.profileOf(rowChain, row.token)} loading={liquidity.loading} />}
                      {flags}
                      {tip && (
                        <LiquidityAdviceLine
                          advice={tip}
                          chain={rowChain}
                          token={meta}
                          listed={listedOn(rows, row.chain)}
                          full={alternatives.length >= MAX_ALTERNATIVES}
                        />
                      )}
                      <Alternatives
                        alternatives={alternatives}
                        tokens={byAddressOn(rowChain)}
                        itemName={name}
                        onRemove={(token) => editRows((r) => removeAlternative(r, i, token))}
                      />
                      {meta && isStock(meta) && (
                        <IssuerFallbacks
                          chain={rowChain}
                          token={meta}
                          itemName={name}
                          listed={listedOn(rows, row.chain)}
                          full={alternatives.length >= MAX_ALTERNATIVES}
                          onAdd={(token) => {
                            const next = addAlternative(rows, i, token);
                            if (next) editRows(() => next);
                            else toast.error(t("baskets.dialog.alternativeRefused"));
                          }}
                        />
                      )}
                    </>
                  );
                  return (
                    <li
                      key={i}
                      data-pinned={row.pinned > 0 || undefined}
                      className={cn("-mx-2 rounded-lg px-2 py-1 transition-colors motion-reduce:transition-none", active === pos && "bg-muted/60")}
                      onMouseEnter={() => setActive(pos)}
                      onMouseLeave={() => setActive(null)}
                      onFocus={() => setActive(pos)}
                      onBlur={() => setActive(null)}
                    >
                      <WeightRowLayout
                        lead={
                          <div className="flex min-w-0 items-center gap-2">
                            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full max-sm:size-2" style={{ background: allocationColor(pos) }} />
                            {cash ? (
                              <span className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2.5 text-sm font-medium">
                                <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <span className="truncate">{t("baskets.bar.stablecoins")}</span>
                              </span>
                            ) : (
                              <div className="min-w-0 flex-1">
                                <BuyContext value={{ ...buySize, buyUsd: rowBuyUsd(row) }}>
                                  <TokenPicker
                                    chain={rowChain}
                                    value={row.token || null}
                                    onChange={(token) => editRows((r) => replaceToken(r, i, token))}
                                    onPickRef={(token) => pickRow(i, token)}
                                    className="h-9 bg-transparent max-sm:px-2 max-sm:text-xs max-sm:[&_[data-slot=token-name]]:hidden"
                                    invalid={Boolean(error) && !row.token}
                                    placeholder={t("baskets.dialog.chooseToken")}
                                    wrappedCoin
                                  />
                                </BuyContext>
                              </div>
                            )}
                          </div>
                        }
                        network={
                          <RowChainField
                            chain={rowChain}
                            label={t("baskets.dialog.rowNetwork", { name })}
                            fixed={cash}
                            onChange={(next) => chooseRowChain(i, next)}
                          />
                        }
                        slider={
                          <Slider
                            aria-label={cash ? t("baskets.dialog.stableShare") : t("baskets.dialog.rowWeight", { n: i + 1 })}
                            min={0}
                            max={100}
                            step={0.5}
                            value={[row.bps / 100]}
                            onValueChange={([v]) => editRows((r) => setWeight(r, i, (v ?? 0) * 100))}
                          />
                        }
                        input={
                          <WeightInput
                            id={weightInputId(i)}
                            label={cash ? t("baskets.dialog.stablePercent") : t("baskets.dialog.rowWeightPercent", { n: i + 1 })}
                            bps={row.bps}
                            onCommit={(bps) => editRows((r) => setWeight(r, i, bps))}
                          />
                        }
                        pin={<PinButton label={t("baskets.dialog.pin", { name })} pinned={row.pinned > 0} onClick={() => editRows((r) => togglePin(r, i))} />}
                        menu={
                          <RowMenu
                            label={t("baskets.dialog.rowActions", { name })}
                            token={meta}
                            removeLabel={cash ? t("baskets.dialog.removeStable") : t("baskets.dialog.removeRow", { n: i + 1 })}
                            canRemove={rows.length > 1}
                            onRemove={() => editRows((r) => removeRow(r, i))}
                            alternatives={alternatives.length}
                            {...(!cash && row.token && { onAddAlternative: () => setPickingAlternative(i) })}
                          />
                        }
                        notes={notes || undefined}
                      />
                    </li>
                  );
                })}
              </ul>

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
                {!cashEntry && (
                  <>
                    <span aria-hidden="true" className="h-5 w-px bg-border max-sm:hidden" />
                    <Button type="button" variant="ghost" className="text-muted-foreground" disabled={full} onClick={() => editRows((r) => addRow(r, CASH))}>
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
                    row.token && row.token !== CASH ? [row.token, ...(row.alternatives ?? [])].map((address) => ({ chain: chainOf(row), address })) : [],
                  ),
                  room: roomFor(rows, MAX_ITEMS),
                  max: MAX_ITEMS,
                  onAdd: addPicked,
                }}
              />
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
                    onPick: (address) => pickRow(pickingRow.index, { chain: pickingRow.chain, address }),
                    onPickRef: (token) => pickRow(pickingRow.index, token),
                  }}
                />
              )}
              <AssetFinderDialog
                open={finding}
                onOpenChange={setFinding}
                add={{
                  onAdd: addFound,
                  has: (o) => listedOn(rows, o.chain === chain ? undefined : o.chain).some((token) => token.toLowerCase() === o.address.toLowerCase()),
                  full: roomFor(rows, MAX_ITEMS) < 1,
                }}
              />
              <AssetPicker
                open={pickingAlternative !== null}
                onOpenChange={(o) => !o && setPickingAlternative(null)}
                chain={pickingAlternative === null ? chain : chainOf(rows[pickingAlternative] ?? {})}
                title={t("baskets.dialog.alternativeTitle", {
                  name: pickingAlternative === null ? "" : (metaOf(rows[pickingAlternative]!)?.symbol ?? ""),
                })}
                selection={{ mode: "single", value: null, onPick: pickAlternative }}
              />
              <BasketNotes chain={chain} rows={rows} tokens={known} />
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
          </FieldGroup>
        </div>
      </Modal>
      {secondChain.dialog}
      <ConfirmDialog
        open={askSplit}
        onOpenChange={setAskSplit}
        title={t("baskets.dialog.splitTitle")}
        description={t.plural("baskets.dialog.splitUnpins", summary.pinnedRows)}
        confirmLabel={t("baskets.dialog.splitEqually")}
        onConfirm={() => editRows(splitEqually)}
      />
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
          discard();
          if (closing) onClose();
        }}
      />
    </BuyContext>
  );
}
