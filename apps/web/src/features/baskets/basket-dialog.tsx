import { useState, type ReactNode } from "react";
import { ChainLabel } from "@/components/common/chain-icon";
import { CircleDollarSignIcon, EllipsisIcon, LockIcon, LockOpenIcon, PlusIcon, ScanSearchIcon, SplitIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { BasketInput, CASH, CHAINS, MAX_ALTERNATIVES, TRUSTED_RANK_MAX, WRAPPED_NATIVE, type Basket, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Modal } from "@/components/common/modal";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContractCheckItems } from "@/components/common/contract-check";
import { TokenPicker } from "@/components/common/token-picker";
import { AssetPicker } from "@/components/common/asset-picker";
import { StockBadges } from "@/components/common/stock-badges";
import { useSaveBasket } from "@/hooks/use-baskets";
import { useTokensByAddress } from "@/hooks/use-tokens";
import { BasketEffect } from "./basket-effect";
import { StockMixNote } from "./stock-mix-note";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { normalizeDecimal, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { isStock, PROVIDER_NAME } from "@/lib/stocks";
import { isCheckable, isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { WeightBar } from "./weight-bar";
import { addTokens, roomFor } from "./add-tokens";
import {
  addAlternative,
  addRow,
  clampBps,
  equalWeights,
  isComplete,
  listedTokens,
  removeAlternative,
  removeRow,
  replaceToken,
  setWeight,
  splitEqually,
  togglePin,
  TOTAL,
  type WeightRow,
} from "./weight-math";

export interface BasketTarget {
  basket?: Basket;
  seed?: { chain?: ChainKey; token?: string };
}

const MAX_ITEMS = 20;
const LABEL = "text-xs font-normal text-muted-foreground";

export function BasketDialog({ target, sectors, onClose }: { target: BasketTarget | null; sectors: string[]; onClose: () => void }) {
  return target ? <Editor key={target.basket?.id ?? "new"} target={target} sectors={sectors} onClose={onClose} /> : null;
}

/** Percent box that commits on blur or Enter, so typing "12." does not jump around. An empty box is a row at 0%. */
function WeightInput({ label, bps, onCommit }: { label: string; bps: number; onCommit: (bps: number) => void }) {
  const shown = bps === 0 ? "" : String(bps / 100);
  return (
    <InputGroup className="w-20 shrink-0 sm:w-[5.5rem]">
      <InputGroupInput
        aria-label={label}
        inputMode="decimal"
        key={bps}
        defaultValue={shown}
        placeholder="0"
        onFocus={(e) => e.currentTarget.select()}
        onBlur={(e) => {
          const text = normalizeDecimal(e.currentTarget.value);
          const v = text === "" ? 0 : Number(text);
          if (Number.isFinite(v) && v >= 0 && clampBps(v * 100) !== bps) onCommit(v * 100);
          // Nothing changed, or the text was not a number: show the row's weight again.
          else e.currentTarget.value = shown;
        }}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        className="text-right tabular-nums"
      />
      <InputGroupAddon align="inline-end">
        <InputGroupText>%</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

/** Pinned rows keep their share when other weights change; setting a weight pins it, this button frees it again. */
function PinButton({ label, pinned, onClick }: { label: string; pinned: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-pressed={pinned}
          onClick={onClick}
          className={cn(pinned ? "text-foreground" : "text-muted-foreground/60")}
        >
          {pinned ? <LockIcon /> : <LockOpenIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{pinned ? t("baskets.dialog.pinnedTip") : t("baskets.dialog.freeTip")}</TooltipContent>
    </Tooltip>
  );
}

/** The rest of a row's actions: check the contract, remove the row. */
function RowMenu({
  label,
  token,
  removeLabel,
  canRemove,
  onRemove,
}: {
  label: string;
  token?: Token;
  removeLabel: string;
  canRemove: boolean;
  onRemove: () => void;
}) {
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className="text-muted-foreground">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        {token && isCheckable(token.chain) && (
          <>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ScanSearchIcon />
                {t("tokens.check.title")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="min-w-52">
                <ContractCheckItems token={token} />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem variant="destructive" disabled={!canRemove} onSelect={onRemove}>
          <Trash2Icon />
          {removeLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The alternatives of one basket item (a logical basket): other tokens for the same thing, chosen by the owner, each shown with
 * its issuer (or, for a crypto token, its address) so clones can be told apart. They are bought only while the item's own token
 * can't be, and what they hold counts toward the item's weight.
 */
function Alternatives({
  alternatives,
  tokens,
  itemName,
  onAdd,
  onRemove,
}: {
  alternatives: readonly string[];
  tokens: ReadonlyMap<string, Token>;
  itemName: string;
  onAdd: () => void;
  onRemove: (token: string) => void;
}) {
  const t = useT();
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0">
      <legend className="sr-only">{t("baskets.dialog.alternativesFor", { name: itemName })}</legend>
      {alternatives.map((address) => {
        const meta = tokens.get(address.toLowerCase());
        const name = meta?.symbol ?? shortMiddle(address);
        const issuer = meta?.stock ? PROVIDER_NAME[meta.stock.provider] : shortMiddle(address);
        return (
          <Badge key={address} variant="outline" className="gap-1 pr-0.5">
            <span className="font-medium">{name}</span>
            <span className="text-muted-foreground">· {issuer}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5 text-muted-foreground"
              aria-label={t("baskets.dialog.removeAlternative", { name })}
              onClick={() => onRemove(address)}
            >
              <XIcon />
            </Button>
          </Badge>
        );
      })}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="text-muted-foreground"
        disabled={alternatives.length >= MAX_ALTERNATIVES}
        title={alternatives.length >= MAX_ALTERNATIVES ? t("baskets.dialog.alternativesFull", { max: MAX_ALTERNATIVES }) : t("baskets.dialog.alternativesHint")}
        onClick={onAdd}
      >
        <PlusIcon data-icon="inline-start" />
        {t("baskets.dialog.addAlternative")}
      </Button>
    </fieldset>
  );
}

/**
 * One basket row on one line: what it holds, a slider, the exact percent, the pin and a menu. On a phone the slider
 * moves to its own line under the rest.
 */
function WeightRowLayout({ lead, slider, input, pin, menu, notes }: Record<"lead" | "slider" | "input" | "pin" | "menu", ReactNode> & { notes?: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-1.5 gap-y-2 sm:grid-cols-[13rem_minmax(0,1fr)_auto_auto_auto] sm:gap-x-2">
      <div className="min-w-0 sm:row-start-1">{lead}</div>
      <div className="col-span-4 row-start-2 px-1 sm:col-span-1 sm:col-start-2 sm:row-start-1">{slider}</div>
      <div className="sm:col-start-3 sm:row-start-1">{input}</div>
      <div className="sm:col-start-4 sm:row-start-1">{pin}</div>
      <div className="sm:col-start-5 sm:row-start-1">{menu}</div>
      {notes && <div className="col-span-4 -mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 sm:col-span-5">{notes}</div>}
    </div>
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
      ? editing.items.map((i) => ({ token: i.token, bps: i.weightBps, pinned: 0, ...(i.alternatives?.length ? { alternatives: i.alternatives } : {}) }))
      : target.seed?.token
        ? [{ token: target.seed.token, bps: TOTAL, pinned: 0 }]
        : equalWeights(2).map((bps) => ({ token: "", bps, pinned: 0 })),
  );
  const [error, setError] = useState<string | null>(null);
  const save = useSaveBasket();
  const [picking, setPicking] = useState(false);
  /** The row an alternative is being picked for. */
  const [pickingAlternative, setPickingAlternative] = useState<number | null>(null);

  const known = useTokensByAddress(
    chain,
    listedTokens(rows).filter((t) => t !== CASH),
  );
  const byAddress = new Map(known.map((t) => [t.address.toLowerCase(), t]));
  // Test chains have no market-cap ranking, so nothing there counts as unranked.
  const ranked = !CHAINS[chain].testnet;

  // The stablecoin share is always listed last.
  const entries = rows.map((row, i) => ({ row, i })).sort((a, b) => Number(a.row.token === CASH) - Number(b.row.token === CASH));
  const cashEntry = entries.find((e) => e.row.token === CASH);
  const full = rows.length >= MAX_ITEMS;

  // The weights always add up to 100%; a row pushed down to 0% still needs a share before Save.
  const ready = isComplete(rows);

  const changeWeight = (i: number, bps: number) => setRows((r) => setWeight(r, i, bps));
  const add = (token: string) => setRows((r) => addRow(r, token));
  const wrapped = WRAPPED_NATIVE[chain];
  const remove = (i: number) => setRows((r) => removeRow(r, i));
  const pin = (i: number) => setRows((r) => togglePin(r, i));
  const setToken = (i: number, token: string) => setRows((r) => replaceToken(r, i, token));
  const pickAlternative = (asset: string) => {
    const i = pickingAlternative;
    setPickingAlternative(null);
    if (i === null) return;
    const next = addAlternative(rows, i, asset);
    if (next) setRows(next);
    else toast.error(t("baskets.dialog.alternativeRefused"));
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
      items: rows.map((r) => ({ token: r.token, weightBps: r.bps, ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}) })),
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

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={editing ? t("baskets.dialog.editTitle") : t("baskets.dialog.newTitle")}
      description={t("baskets.dialog.description")}
      footer={
        <>
          {(error || !ready) && (
            <div className="mr-auto flex min-w-0 flex-col gap-1 sm:flex-1">
              {error && <FieldError role="alert">{error}</FieldError>}
              {!ready && (
                <p id="b-save-reason" className="text-sm text-muted-foreground">
                  {t("baskets.dialog.saveNeedsShares")}
                </p>
              )}
            </div>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={save.isPending || !ready} aria-describedby={ready ? undefined : "b-save-reason"}>
            {save.isPending && <Spinner data-icon="inline-start" />}
            {editing ? t("baskets.dialog.save") : t("baskets.dialog.create")}
          </Button>
        </>
      }
    >
      <FieldGroup className="gap-6">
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
              onChange={(e) => setName(e.target.value)}
              placeholder={t("baskets.dialog.namePlaceholder")}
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
                setChain(v as ChainKey);
                setRows((r) => r.map((x) => (x.token === CASH ? x : { token: "", bps: x.bps, pinned: x.pinned })));
              }}
            >
              <SelectTrigger id="b-chain" size="xl" className="w-full">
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
          <Field className="gap-1.5 sm:col-span-2">
            <FieldLabel htmlFor="b-desc" className={LABEL}>
              {t("baskets.dialog.descriptionLabel")}
            </FieldLabel>
            <Input
              id="b-desc"
              size="xl"
              value={description}
              maxLength={300}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("baskets.dialog.optional")}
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

        <section className="flex flex-col gap-4" aria-labelledby="b-alloc" aria-describedby="b-alloc-hint">
          <div className="flex flex-col gap-0.5 border-t pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="b-alloc" className="text-sm font-medium">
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
            <p id="b-alloc-hint" className="text-xs text-muted-foreground">
              {t("baskets.dialog.weightsHint")}
              {editing && <> {t("baskets.dialog.editNote")}</>}
            </p>
          </div>
          <WeightBar chain={chain} items={rows.map((r) => ({ token: r.token || null, bps: r.bps }))} />

          <ul className="flex flex-col gap-3">
            {entries.map(({ row, i }) => {
              const cash = row.token === CASH;
              const meta = cash ? undefined : byAddress.get(row.token.toLowerCase());
              const name = cash ? t("baskets.bar.stablecoins") : (meta?.symbol ?? t("baskets.dialog.rowN", { n: i + 1 }));
              const heldAsWrapped = wrapped?.address === row.token.toLowerCase();
              const unranked = Boolean(meta && ranked && !isStock(meta) && meta.rank === null);
              const flags = meta && (isStock(meta) || unranked || isThinLiquidity(meta) || heldAsWrapped) && (
                <>
                  {isStock(meta) && <StockBadges token={meta} />}
                  {unranked && <Badge variant="warning">{t("pickers.notTop", { n: TRUSTED_RANK_MAX })}</Badge>}
                  {isThinLiquidity(meta) && <span className="text-xs text-warning">{t("pickers.thinLiquidity")}</span>}
                  {heldAsWrapped && wrapped && (
                    <span className="text-xs text-muted-foreground">
                      {t("baskets.dialog.heldAsWrapped", { coin: CHAINS[chain].nativeSymbol, wrapped: wrapped.symbol })}
                    </span>
                  )}
                </>
              );
              const notes = (flags || (!cash && row.token)) && (
                <>
                  {flags}
                  {!cash && row.token && (
                    <Alternatives
                      alternatives={row.alternatives ?? []}
                      tokens={byAddress}
                      itemName={name}
                      onAdd={() => setPickingAlternative(i)}
                      onRemove={(token) => setRows((r) => removeAlternative(r, i, token))}
                    />
                  )}
                </>
              );
              return (
                <li key={i} data-pinned={row.pinned > 0 || undefined}>
                  <WeightRowLayout
                    lead={
                      cash ? (
                        <span className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-dashed px-2.5 text-sm font-medium">
                          <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="truncate">{t("baskets.bar.stablecoins")}</span>
                        </span>
                      ) : (
                        <TokenPicker
                          chain={chain}
                          value={row.token || null}
                          onChange={(token) => setToken(i, token)}
                          invalid={Boolean(error) && !row.token}
                          placeholder={t("baskets.dialog.chooseToken")}
                          wrappedCoin
                        />
                      )
                    }
                    slider={
                      <Slider
                        aria-label={cash ? t("baskets.dialog.stableShare") : t("baskets.dialog.rowWeight", { n: i + 1 })}
                        min={0}
                        max={100}
                        step={0.5}
                        value={[row.bps / 100]}
                        onValueChange={([v]) => changeWeight(i, (v ?? 0) * 100)}
                      />
                    }
                    input={
                      <WeightInput
                        label={cash ? t("baskets.dialog.stablePercent") : t("baskets.dialog.rowWeightPercent", { n: i + 1 })}
                        bps={row.bps}
                        onCommit={(bps) => changeWeight(i, bps)}
                      />
                    }
                    pin={<PinButton label={t("baskets.dialog.pin", { name })} pinned={row.pinned > 0} onClick={() => pin(i)} />}
                    menu={
                      <RowMenu
                        label={t("baskets.dialog.rowActions", { name })}
                        token={meta}
                        removeLabel={cash ? t("baskets.dialog.removeStable") : t("baskets.dialog.removeRow", { n: i + 1 })}
                        canRemove={rows.length > 1}
                        onRemove={() => remove(i)}
                      />
                    }
                    notes={notes || undefined}
                  />
                </li>
              );
            })}
          </ul>

          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={full} onClick={() => setPicking(true)}>
              <PlusIcon data-icon="inline-start" />
              {t("baskets.dialog.addToken")}
            </Button>
            {!cashEntry && (
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" disabled={full} onClick={() => add(CASH)}>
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
              taken: rows.map((r) => r.token).filter((token) => token && token !== CASH),
              room: roomFor(rows, MAX_ITEMS),
              max: MAX_ITEMS,
              onAdd: (tokens) => setRows((r) => addTokens(r, tokens)),
            }}
          />
          <AssetPicker
            open={pickingAlternative !== null}
            onOpenChange={(o) => !o && setPickingAlternative(null)}
            chain={chain}
            title={t("baskets.dialog.alternativeTitle", {
              name: pickingAlternative === null ? "" : (byAddress.get(rows[pickingAlternative]?.token.toLowerCase() ?? "")?.symbol ?? ""),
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
          {editing && <BasketEffect basketId={editing.id} items={rows.map((r) => ({ token: r.token, weightBps: r.bps }))} />}
        </section>
      </FieldGroup>
    </Modal>
  );
}
