import { useRef, useState } from "react";
import { ChainLabel } from "@/components/common/chain-icon";
import { CircleDollarSignIcon, PlusIcon, SplitIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { BasketInput, CASH, CHAINS, TRUSTED_RANK_MAX, WRAPPED_NATIVE, type Basket, type ChainKey } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Modal } from "@/components/common/modal";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ContractCheckMenu } from "@/components/common/contract-check";
import { TokenPicker } from "@/components/common/token-picker";
import { TokenPickerDialog } from "@/components/common/token-picker-dialog";
import { StockBadges } from "@/components/common/stock-badges";
import { useSaveBasket } from "@/hooks/use-baskets";
import { useTokensByAddress } from "@/hooks/use-tokens";
import { BasketEffect } from "./basket-effect";
import { StockMixNote } from "./stock-mix-note";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { formatPct, normalizeDecimal } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { WeightBar } from "./weight-bar";
import { addTokens, roomFor } from "./add-tokens";
import {
  addRow,
  allocated,
  clampBps,
  equalWeights,
  fillRest,
  keepRestInCash,
  removeRow,
  scaleTo100,
  setWeight,
  splitEqually,
  TOTAL,
  type WeightRow,
} from "./weight-math";

export interface BasketTarget {
  basket?: Basket;
  seed?: { chain?: ChainKey; token?: string };
}

const MAX_ITEMS = 20;

/** A weight as people write it: "40%", "92.5%", "33.33%". */
const pct = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2 });

export function BasketDialog({ target, sectors, onClose }: { target: BasketTarget | null; sectors: string[]; onClose: () => void }) {
  return target ? <Editor key={target.basket?.id ?? "new"} target={target} sectors={sectors} onClose={onClose} /> : null;
}

/** Percent box that commits on blur or Enter, so typing "12." does not jump around. An empty box is a row at 0%. */
function WeightInput({ label, bps, onCommit }: { label: string; bps: number; onCommit: (bps: number) => void }) {
  const shown = bps === 0 ? "" : String(bps / 100);
  return (
    <InputGroup className="w-24 shrink-0">
      <InputGroupInput
        aria-label={label}
        inputMode="decimal"
        key={bps}
        defaultValue={shown}
        placeholder="0"
        onBlur={(e) => {
          const text = normalizeDecimal(e.currentTarget.value);
          const v = text === "" ? 0 : Number(text);
          if (Number.isFinite(v) && v >= 0 && clampBps(v * 100) !== bps) onCommit(v * 100);
          // Nothing changed, or the text was not a number: show the row's weight again.
          else e.currentTarget.value = shown;
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>%</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

function RemoveButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label={label} disabled={disabled} onClick={onClick}>
      <Trash2Icon />
    </Button>
  );
}

function Editor({ target, sectors, onClose }: { target: BasketTarget; sectors: string[]; onClose: () => void }) {
  const t = useT();
  const editing = target.basket;
  const [name, setName] = useState(editing?.name ?? "");
  const [chain, setChain] = useState<ChainKey>(editing?.chain ?? target.seed?.chain ?? "ethereum");
  const [sector, setSector] = useState(editing?.sector ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [rows, setRows] = useState<WeightRow[]>(() =>
    editing
      ? editing.items.map((i) => ({ token: i.token, bps: i.weightBps, edited: 0 }))
      : target.seed?.token
        ? [{ token: target.seed.token, bps: TOTAL, edited: 0 }]
        : equalWeights(2).map((bps) => ({ token: "", bps, edited: 0 })),
  );
  const [error, setError] = useState<string | null>(null);
  const save = useSaveBasket();
  const statusRef = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);

  const known = useTokensByAddress(
    chain,
    rows.map((r) => r.token).filter((t) => t && t !== CASH),
  );
  const byAddress = new Map(known.map((t) => [t.address.toLowerCase(), t]));
  // Test chains have no market-cap ranking, so nothing there counts as unranked.
  const ranked = !CHAINS[chain].testnet;

  const entries = rows.map((row, i) => ({ row, i }));
  const cashEntry = entries.find((e) => e.row.token === CASH);
  const tokenEntries = entries.filter((e) => e.row.token !== CASH);
  const full = rows.length >= MAX_ITEMS;

  // The sum is free while editing; Save waits for exactly 100% with a share on every row.
  const sumBps = allocated(rows);
  const left = TOTAL - sumBps;
  const emptyRow = rows.some((r) => r.bps === 0);
  const ready = left === 0 && !emptyRow;
  const status =
    left > 0
      ? t("baskets.dialog.allocated", { allocated: pct(sumBps), left: pct(left) })
      : left < 0
        ? t("baskets.dialog.over", { over: pct(-left) })
        : t("baskets.dialog.allocatedAll", { allocated: pct(sumBps) });

  const changeWeight = (i: number, bps: number) => setRows((r) => setWeight(r, i, bps));
  const add = (token: string) => setRows((r) => addRow(r, token));
  const wrapped = WRAPPED_NATIVE[chain];
  const remove = (i: number) => setRows((r) => removeRow(r, i));
  const setToken = (i: number, token: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, token } : x)));
  /** A fix always brings the sum to 100%, so its button goes away: focus moves to the line that says so. */
  const fix = (apply: (r: WeightRow[]) => WeightRow[]) => {
    setRows(apply);
    statusRef.current?.focus();
  };

  async function submit() {
    setError(null);
    if (!ready) return;
    if (rows.some((r) => !r.token)) return setError(t("baskets.dialog.chooseEveryRow"));
    if (rows.every((r) => r.token === CASH)) return setError(t("baskets.dialog.addOne"));
    const parsed = BasketInput.safeParse({
      name: name.trim(),
      chain,
      description: description.trim(),
      sector: sector.trim(),
      items: rows.map((r) => ({ token: r.token, weightBps: r.bps })),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? t("strategies.errors.checkForm"));
    try {
      await save.mutateAsync({ id: editing?.id, input: parsed.data });
      toast.success(editing ? t("baskets.dialog.updated") : t("baskets.dialog.created"), { description: parsed.data.name });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("baskets.dialog.saveFailed"));
    }
  }

  const addButton = (label: string, onClick: () => void) => (
    <Button type="button" variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground" disabled={full} onClick={onClick}>
      <PlusIcon data-icon="inline-start" />
      {label}
    </Button>
  );

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}
      description={t("baskets.dialog.description")}
      footer={
        <>
          {(error || !ready) && (
            <div className="mr-auto flex min-w-0 flex-col gap-1 sm:flex-1">
              {error && <FieldError role="alert">{error}</FieldError>}
              {!ready && (
                <p id="b-save-reason" className="text-sm text-muted-foreground">
                  {left !== 0 ? t("baskets.dialog.saveNeeds100") : t("baskets.dialog.saveNeedsShares")}
                </p>
              )}
            </div>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={save.isPending || !ready} aria-describedby={ready ? undefined : "b-save-reason b-alloc-status"}>
            {save.isPending && <Spinner data-icon="inline-start" />}
            {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
          </Button>
        </>
      }
    >
      <FieldGroup className="gap-8">
        <FieldGroup className="gap-4">
          <Field data-invalid={Boolean(error && !name.trim()) || undefined}>
            <FieldLabel htmlFor="b-name">{t("baskets.dialog.name")}</FieldLabel>
            <Input
              id="b-name"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("baskets.dialog.namePlaceholder")}
              autoComplete="off"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="b-chain">{t("baskets.dialog.chain")}</FieldLabel>
              <Select
                value={chain}
                disabled={Boolean(editing)}
                onValueChange={(v) => {
                  setChain(v as ChainKey);
                  setRows((r) => r.map((x) => (x.token === CASH ? x : { ...x, token: "" })));
                }}
              >
                <SelectTrigger id="b-chain" className="w-full">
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
            </Field>
            <Field>
              <FieldLabel htmlFor="b-sector">{t("baskets.dialog.sector")}</FieldLabel>
              <Input
                id="b-sector"
                list="b-sectors"
                value={sector}
                maxLength={40}
                onChange={(e) => setSector(e.target.value)}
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
          <Field>
            <FieldLabel htmlFor="b-desc">{t("baskets.dialog.descriptionLabel")}</FieldLabel>
            <Textarea
              id="b-desc"
              value={description}
              maxLength={300}
              rows={2}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("baskets.dialog.optional")}
            />
          </Field>
        </FieldGroup>

        <section className="flex flex-col gap-6" aria-labelledby="b-alloc">
          <div className="flex items-center justify-between gap-2">
            <h3 id="b-alloc" className="text-base font-semibold">
              {t("baskets.dialog.weights")}
            </h3>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-mr-2 text-muted-foreground"
              onClick={() => setRows(splitEqually)}
              disabled={rows.length < 2}
            >
              <SplitIcon data-icon="inline-start" />
              {t("baskets.dialog.splitEqually")}
            </Button>
          </div>
          {editing && <p className="-mt-3 text-sm text-muted-foreground">{t("baskets.dialog.editNote")}</p>}
          <WeightBar chain={chain} items={rows.map((r) => ({ token: r.token || null, bps: r.bps }))} />

          <div className="flex flex-col gap-4">
            {tokenEntries.length > 0 && (
              <ul className="flex flex-col gap-4">
                {tokenEntries.map(({ row, i }) => {
                  const meta = byAddress.get(row.token.toLowerCase());
                  return (
                    <li key={i} className="flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        <TokenPicker
                          chain={chain}
                          value={row.token || null}
                          onChange={(token) => setToken(i, token)}
                          invalid={Boolean(error) && !row.token}
                          placeholder={t("baskets.dialog.chooseToken")}
                          className="flex-1"
                        />
                        <WeightInput label={t("baskets.dialog.rowWeightPercent", { n: i + 1 })} bps={row.bps} onCommit={(bps) => changeWeight(i, bps)} />
                        <RemoveButton label={t("baskets.dialog.removeRow", { n: i + 1 })} disabled={rows.length === 1} onClick={() => remove(i)} />
                      </div>
                      {meta && (
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {isStock(meta) && <StockBadges token={meta} />}
                          {ranked && !isStock(meta) && meta.rank === null && <Badge variant="warning">{t("pickers.notTop", { n: TRUSTED_RANK_MAX })}</Badge>}
                          {isThinLiquidity(meta) && <span className="text-xs text-warning">{t("pickers.thinLiquidity")}</span>}
                          {wrapped?.address === row.token.toLowerCase() && (
                            <span className="text-xs text-muted-foreground">
                              {t("baskets.dialog.heldAsWrapped", { coin: CHAINS[chain].nativeSymbol, wrapped: wrapped.symbol })}
                            </span>
                          )}
                          <ContractCheckMenu token={meta} />
                        </div>
                      )}
                      <Slider
                        aria-label={t("baskets.dialog.rowWeight", { n: i + 1 })}
                        min={0}
                        max={100}
                        step={0.5}
                        value={[row.bps / 100]}
                        onValueChange={([v]) => changeWeight(i, (v ?? 0) * 100)}
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {addButton(t("baskets.dialog.addToken"), () => setPicking(true))}
            <TokenPickerDialog
              open={picking}
              onOpenChange={setPicking}
              chain={chain}
              taken={rows.map((r) => r.token).filter((token) => token && token !== CASH)}
              room={roomFor(rows, MAX_ITEMS)}
              max={MAX_ITEMS}
              onAdd={(tokens) => setRows((r) => addTokens(r, tokens))}
            />
            <StockMixNote tokens={known} />
          </div>

          {cashEntry ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 min-w-0 flex-1 items-center gap-2 text-sm font-medium">
                  <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  {t("baskets.dialog.keepStable")}
                </span>
                <WeightInput label={t("baskets.dialog.stablePercent")} bps={cashEntry.row.bps} onCommit={(bps) => changeWeight(cashEntry.i, bps)} />
                <RemoveButton label={t("baskets.dialog.removeStable")} disabled={rows.length === 1} onClick={() => remove(cashEntry.i)} />
              </div>
              <Slider
                aria-label={t("baskets.dialog.stableShare")}
                min={0}
                max={100}
                step={0.5}
                value={[cashEntry.row.bps / 100]}
                onValueChange={([v]) => changeWeight(cashEntry.i, (v ?? 0) * 100)}
              />
            </div>
          ) : (
            addButton(t("baskets.dialog.addStable"), () => add(CASH))
          )}
          {full && <p className="text-sm text-muted-foreground">{t("baskets.dialog.full", { max: MAX_ITEMS })}</p>}

          <div className="flex flex-col gap-3 border-t pt-4">
            <div
              ref={statusRef}
              id="b-alloc-status"
              role="status"
              aria-live="polite"
              tabIndex={-1}
              className="flex flex-col gap-1 rounded-sm text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <p className={cn("font-medium tabular-nums", left > 0 ? "text-warning" : left < 0 ? "text-danger" : "text-muted-foreground")}>{status}</p>
              {emptyRow && <p className="text-muted-foreground">{t("baskets.dialog.emptyShare")}</p>}
            </div>
            {left !== 0 && (
              <fieldset aria-label={t("baskets.dialog.fixes")} className="flex min-w-0 flex-wrap gap-2">
                {left > 0 && tokenEntries.length > 0 && (
                  <Button type="button" variant="outline" size="sm" onClick={() => fix(fillRest)}>
                    {t("baskets.dialog.fillRest")}
                  </Button>
                )}
                <Button type="button" variant="outline" size="sm" onClick={() => fix(scaleTo100)}>
                  {t("baskets.dialog.scaleTo100")}
                </Button>
                {left > 0 && (Boolean(cashEntry) || !full) && (
                  <Button type="button" variant="outline" size="sm" onClick={() => fix(keepRestInCash)}>
                    <CircleDollarSignIcon data-icon="inline-start" />
                    {t("baskets.dialog.keepRestStable")}
                  </Button>
                )}
              </fieldset>
            )}
          </div>
          {editing && <BasketEffect basketId={editing.id} items={rows.map((r) => ({ token: r.token, weightBps: r.bps }))} />}
        </section>
      </FieldGroup>
    </Modal>
  );
}
