import { useMemo, useRef, useState } from "react";
import { CircleDollarSignIcon, PlusIcon, SearchIcon, SplitIcon } from "lucide-react";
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
} from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { ChainLabel } from "@/components/common/chain-icon";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DraftNotice, DraftStatusLine } from "@/components/common/draft-notice";
import { LiquidityChip } from "@/components/common/liquidity-chip";
import { Modal } from "@/components/common/modal";
import { TokenPicker } from "@/components/common/token-picker";
import { AssetPicker } from "@/components/common/asset-picker";
import { StockBadges } from "@/components/common/stock-badges";
import { useSaveBasket } from "@/hooks/use-baskets";
import { loadDraft, useDraftAutosave, useDraftScope } from "@/hooks/use-form-draft";
import { useLiquidity } from "@/hooks/use-liquidity";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { draftNoticeState, NEW_BASE, stableJson } from "@/lib/drafts";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { addTokens, roomFor } from "./add-tokens";
import { AssetFinderDialog } from "./asset-finder-dialog";
import { BasketEffect } from "./basket-effect";
import { DEFAULT_BATCH_USD, parseBatch, rowAdvice, rowTokens } from "./basket-liquidity";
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
import { Alternatives, IssuerFallbacks, LiquidityAdviceLine, PinButton, RowMenu, WeightInput, WeightRowLayout } from "./basket-rows";
import { RowPlacement } from "./row-placement";
import { useTypicalBatchUsd } from "./use-typical-batch";
import { StockMixNote } from "./stock-mix-note";
import { segmentColor, WeightBar } from "./weight-bar";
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
}

const MAX_ITEMS = 20;
/** From this many rows the list tightens up so a long basket still fits on a screen or two. */
const LONG_BASKET = 8;
const LABEL = "text-xs font-normal text-muted-foreground";
const weightInputId = (i: number) => `b-w-${i}`;

export function BasketDialog({ target, sectors, onClose }: { target: BasketTarget | null; sectors: string[]; onClose: () => void }) {
  return target ? <Editor key={target.basket?.id ?? "new"} target={target} sectors={sectors} onClose={onClose} /> : null;
}

function Editor({ target, sectors, onClose }: { target: BasketTarget; sectors: string[]; onClose: () => void }) {
  const t = useT();
  const editing = target.basket;
  const initial = useMemo(() => initialForm(editing, target.seed), [editing, target.seed]);

  // An unsaved draft of this basket (or of a new one) left in this browser. It refills the form on its own only when it was made
  // from the version saved now and the editor did not open with a token of its own; otherwise the person is asked first.
  const scope = useDraftScope();
  const [stored] = useState(() => loadDraft(scope, "basket", editing?.id ?? "new", sanitizeBasketDraft));
  const autoRestore = stored !== null && stored.base === (editing ? basketBase(editing) : NEW_BASE) && !(target.seed && !editing);
  const [offer, setOffer] = useState<"stale" | "found" | null>(stored && !autoRestore ? (editing ? "stale" : "found") : null);
  const [restored, setRestored] = useState(autoRestore);
  /** A saved basket's chain never changes, whatever a draft says. */
  const fromStored = (values: BasketForm): BasketForm => (editing ? { ...values, chain: editing.chain } : values);
  const [form, setForm] = useState<BasketForm>(() => (autoRestore && stored ? fromStored(stored.values) : initial));
  const { name, chain, sector, description, rows } = form;

  const [error, setError] = useState<string | null>(null);
  /** Pinned rows the last edit had to take a share from: named in the summary so a pinned weight never moves silently. */
  const [released, setReleased] = useState<string[]>([]);
  /** The row pointed at or being edited, by its place in the list: the bar highlights its segment. */
  const [active, setActive] = useState<number | null>(null);
  const [askSplit, setAskSplit] = useState(false);
  /** Discard the draft: on its own ("discard"), or because the window closes and no draft could be kept ("close"). */
  const [askDiscard, setAskDiscard] = useState<"discard" | "close" | null>(null);
  const [picking, setPicking] = useState(false);
  /** The asset finder, opened from the basket: it can add a token of any chain. */
  const [finding, setFinding] = useState(false);
  /** The row an alternative is being picked for. */
  const [pickingAlternative, setPickingAlternative] = useState<number | null>(null);
  /** The typical batch as typed; null until it is touched, when it is the strategies' own (or $100). Not part of the basket. */
  const [batchText, setBatchText] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const save = useSaveBasket();

  const dirty = stableJson(form) !== stableJson(initial);
  const autosave = useDraftAutosave({
    scope,
    kind: "basket",
    id: editing?.id ?? "new",
    base: editing ? basketBase(editing) : NEW_BASE,
    values: form,
    dirty,
    paused: offer !== null,
    restored: autoRestore ? stored : null,
  });
  const atRisk = dirty && (autosave.status === "failed" || autosave.status === "conflict");

  /** The chain a row's token is on: its own when it names one, else the basket's. */
  const chainOf = (row: Pick<WeightRow, "chain">): ChainKey => row.chain ?? chain;
  const known = useTokensOnChains(
    rows.flatMap((r) => (r.token && r.token !== CASH ? [r.token, ...(r.alternatives ?? [])].map((address) => ({ chain: chainOf(r), address })) : [])),
  );
  const byAddressOn = (on: ChainKey) => new Map(known.filter((k) => k.chain === on).map((k) => [k.address.toLowerCase(), k]));
  const metaOf = (row: WeightRow): Token | undefined => known.find((k) => k.chain === chainOf(row) && k.address.toLowerCase() === row.token.toLowerCase());
  /** A basket with a token on another chain: every row then says which chain it is on, and why. */
  const multi = rows.some((r) => r.chain);
  const defaultBatch = String(useTypicalBatchUsd(editing?.id));
  const batch = parseBatch(batchText ?? defaultBatch);
  // Each token's liquidity at its share of the batch; looking measures it, and the advice waits for a batch that is a number.
  const looked = rowTokens(chain, rows, batch ?? DEFAULT_BATCH_USD);
  const liquidity = useLiquidity(looked);
  const advice = rowAdvice(rows, (token, on) => liquidity.profileOf(on ?? chain, token), batch);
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
      focusProblem();
    };
    if (rows.some((r) => !r.token)) return fail(t("baskets.dialog.chooseEveryRow"));
    if (rows.every((r) => r.token === CASH)) return fail(t("baskets.dialog.addOne"));
    if (!name.trim()) return fail(t("baskets.dialog.nameNeeded"));
    const parsed = BasketInput.safeParse(basketPayload(form));
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? t("strategies.errors.checkForm"));
    submitting.current = true;
    try {
      await save.mutateAsync({ id: editing?.id, input: parsed.data });
      // Applied: the draft is done with. A failed save keeps it.
      autosave.clear();
      toast.success(editing ? t("baskets.dialog.updated") : t("baskets.dialog.created"), { description: parsed.data.name });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("baskets.dialog.saveFailed"));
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

  /** An option of the asset finder joins the basket; on a chain other than the basket's own, the row names it. */
  const addFound = (option: PlacementOption) => {
    setFinding(false);
    editRows((r) => addTokens(r, [option.address], option.chain === chain ? undefined : option.chain));
    toast.success(t("baskets.dialog.foundAdded", { name: option.symbol, chain: chainShortName(option.chain) }));
  };

  return (
    <>
      <Modal
        open
        onOpenChange={(o) => !o && requestClose()}
        size="xl"
        title={editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}
        description={t("baskets.dialog.description")}
        footer={
          <>
            <div className="mr-auto flex min-w-0 flex-col gap-1 text-sm sm:flex-1" aria-live="polite">
              {error && <FieldError role="alert">{error}</FieldError>}
              {!ready && (
                <p id="b-save-reason" className="text-muted-foreground">
                  {t("baskets.dialog.saveNeedsShares")}
                </p>
              )}
              {ready && !error && dirty && <DraftStatusLine status={autosave.status} />}
            </div>
            {/* One row on a phone too, so the footer leaves room for the rows. */}
            <div className="flex gap-2 max-sm:w-full">
              {dirty && (
                <Button variant="ghost" className="max-sm:flex-1" onClick={() => setAskDiscard("discard")}>
                  {t("drafts.discard")}
                </Button>
              )}
              <Button variant="outline" className="max-sm:flex-1" onClick={requestClose}>
                {atRisk ? t("common.cancel") : t("common.close")}
              </Button>
            </div>
            <Button onClick={() => void submit()} loading={save.isPending} disabled={!ready} aria-describedby={ready ? undefined : "b-save-reason"}>
              {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
            </Button>
          </>
        }
      >
        <div ref={bodyRef}>
          <FieldGroup className="gap-6">
            <DraftNotice
              state={draftNoticeState(offer, restored && dirty, autosave.status)}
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
            <div className="grid gap-x-3 gap-y-3 sm:grid-cols-3">
              <Field className="gap-1.5 sm:col-span-2" data-invalid={Boolean(error && !name.trim()) || undefined}>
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
                <FieldLabel htmlFor="b-chain" className={LABEL}>
                  {t("baskets.dialog.chain")}
                </FieldLabel>
                <Select
                  value={chain}
                  disabled={Boolean(editing)}
                  onValueChange={(v) => {
                    // Tokens belong to one chain: the rows keep their shares and lose their tokens.
                    touch();
                    setReleased([]);
                    setForm((f) => ({
                      ...f,
                      chain: v as ChainKey,
                      rows: f.rows.map((x) => (x.token === CASH ? x : { token: "", bps: x.bps, pinned: x.pinned })),
                    }));
                  }}
                >
                  <SelectTrigger id="b-chain" size="xl" className="w-full" aria-describedby={editing ? "b-chain-hint" : undefined}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ORDERED_CHAIN_KEYS.map((k) => (
                        <SelectItem key={k} value={k}>
                          <ChainLabel chain={k} short />
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {editing && (
                  <p id="b-chain-hint" className="text-xs text-muted-foreground">
                    {t("baskets.dialog.chainFixed")}
                  </p>
                )}
              </Field>
              <Field className="gap-1.5 sm:col-span-2">
                <FieldLabel htmlFor="b-desc" className={LABEL}>
                  {t("baskets.dialog.descriptionLabel")}
                </FieldLabel>
                <Textarea
                  id="b-desc"
                  rows={2}
                  value={description}
                  maxLength={300}
                  onChange={(e) => patch({ description: e.target.value })}
                  placeholder={t("baskets.dialog.optional")}
                  className="max-h-40 min-h-11"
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

            <section className="flex flex-col gap-3" aria-labelledby="b-alloc" aria-describedby="b-alloc-hint">
              {/* The total stays in view while a long basket scrolls under it. */}
              <div className="sticky -top-4 z-10 -mx-4 flex flex-col gap-2 border-b bg-popover px-4 pt-4 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="b-alloc" className="flex items-baseline gap-2 text-sm font-medium">
                    {t("baskets.dialog.weights")}
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">
                      {t("baskets.dialog.itemsOf", { count: rows.length, max: MAX_ITEMS })}
                    </span>
                  </h3>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="-mr-2 text-muted-foreground"
                    onClick={() => (summary.pinnedRows > 0 ? setAskSplit(true) : editRows(splitEqually))}
                    disabled={rows.length < 2}
                  >
                    <SplitIcon data-icon="inline-start" />
                    {t("baskets.dialog.splitEqually")}
                  </Button>
                </div>
                <WeightBar
                  chain={chain}
                  items={entries.map(({ row }) => ({ token: row.token || null, bps: row.bps, ...(row.chain && { chain: row.chain }) }))}
                  legend={false}
                  labels={entries.map(({ row, i }) => rowName(row, i))}
                  activeIndex={active}
                  onSegmentHover={setActive}
                  onSegmentClick={focusRow}
                />
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums" aria-live="polite">
                  <span className={cn("font-medium", summary.total === TOTAL ? "text-foreground" : "text-destructive")}>
                    {t("baskets.dialog.total", { pct: formatPct(summary.total / 100, { digits: 2 }) })}
                  </span>
                  {summary.pinnedRows > 0 && <span>{t("baskets.dialog.pinnedShare", { pct: formatPct(summary.pinned / 100, { digits: 2 }) })}</span>}
                  {summary.zeroRows > 0 && <span className="text-warning">{t.plural("baskets.dialog.zeroRows", summary.zeroRows)}</span>}
                  {releasedNames.length > 0 && <span className="text-foreground">{t("baskets.dialog.unpinned", { list: releasedNames.join(", ") })}</span>}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <p id="b-alloc-hint" className="text-xs text-muted-foreground">
                  {t("baskets.dialog.weightsHint")}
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

              <ul className={cn("flex flex-col", long ? "gap-1" : "gap-2")}>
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
                  const placed = multi && !cash && row.token.length >= 20;
                  const notes = (placed || lookedAt || flags || alternatives.length > 0) && (
                    <>
                      {placed && <RowPlacement chain={rowChain} token={row.token} buyUsd={(batch ?? DEFAULT_BATCH_USD) * (row.bps / 10_000)} />}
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
                            <span
                              aria-hidden="true"
                              className="size-2.5 shrink-0 rounded-[3px] max-sm:hidden"
                              style={{ background: row.token ? segmentColor(pos, entries.length) : "var(--muted)" }}
                            />
                            {cash ? (
                              <span className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-dashed px-2.5 text-sm font-medium">
                                <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <span className="truncate">{t("baskets.bar.stablecoins")}</span>
                              </span>
                            ) : (
                              <div className="min-w-0 flex-1">
                                <TokenPicker
                                  chain={rowChain}
                                  value={row.token || null}
                                  onChange={(token) => editRows((r) => replaceToken(r, i, token))}
                                  invalid={Boolean(error) && !row.token}
                                  placeholder={t("baskets.dialog.chooseToken")}
                                  wrappedCoin
                                />
                              </div>
                            )}
                          </div>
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

              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" disabled={full} onClick={() => setPicking(true)}>
                  <PlusIcon data-icon="inline-start" />
                  {t("baskets.dialog.addToken")}
                </Button>
                <Button type="button" variant="outline" disabled={full} onClick={() => setFinding(true)}>
                  <SearchIcon data-icon="inline-start" />
                  {t("baskets.finder.trigger")}
                </Button>
                {!cashEntry && (
                  <Button type="button" variant="ghost" className="text-muted-foreground" disabled={full} onClick={() => editRows((r) => addRow(r, CASH))}>
                    <CircleDollarSignIcon data-icon="inline-start" />
                    {t("baskets.dialog.addStable")}
                  </Button>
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
                  taken: listedOn(rows, undefined).filter((token) => token && token !== CASH),
                  room: roomFor(rows, MAX_ITEMS),
                  max: MAX_ITEMS,
                  onAdd: (tokens) => editRows((r) => addTokens(r, tokens)),
                }}
              />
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
              <StockMixNote tokens={known} />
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
    </>
  );
}
