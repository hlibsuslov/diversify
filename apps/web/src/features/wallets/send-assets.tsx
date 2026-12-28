import { useId, useState } from "react";
import { CheckIcon, CircleAlertIcon, SearchIcon } from "lucide-react";
import { CHAINS, formatUnits, NATIVE, type Balance, type ChainKey, type WithdrawEstimate } from "@diversify/shared";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CHIPS, feeText, MAX, usdOf, type Planned, type RowStatus, type SendMode } from "./send-model";

/** One token of the wallet as the Amount step shows it. */
export interface AssetRow {
  balance: Balance;
  selected: boolean;
  /** The amount field's text. */
  text: string;
  preset: number | null;
  /** The most that can be sent without taking strategies' money, base units. */
  sendable: bigint;
  /** What no strategy, open buy or transfer claims (ADR 0006); undefined until known. */
  free: bigint | undefined;
  estimate: WithdrawEstimate | undefined;
  estimating: boolean;
  planned: Planned | null;
  status: RowStatus;
}

const STATUS_TEXT: Record<RowStatus, MessageKey> = {
  ready: "wallets.transfer.rowReady",
  committed: "wallets.transfer.rowCommitted",
  notFree: "wallets.transfer.rowNotFree",
  empty: "wallets.transfer.rowEnter",
  invalid: "wallets.transfer.rowInvalid",
  above: "wallets.transfer.rowAbove",
  fee: "wallets.transfer.rowFee",
};

interface Props {
  chain: ChainKey;
  mode: SendMode;
  onMode: (mode: SendMode) => void;
  rows: AssetRow[];
  loading: boolean;
  onToggle: (asset: string) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onText: (asset: string, text: string) => void;
  onPreset: (asset: string, pct: number) => void;
}

const MODES: { value: SendMode; label: MessageKey }[] = [
  { value: "single", label: "wallets.transfer.modeSingle" },
  { value: "multiple", label: "wallets.transfer.modeMultiple" },
  { value: "all", label: "wallets.transfer.modeAll" },
];

const chipText = (pct: number, t: ReturnType<typeof useT>) => (pct === MAX ? t("wallets.withdraw.max") : t("wallets.transfer.chip", { pct }));
const chipLabel = (pct: number, t: ReturnType<typeof useT>) => (pct === MAX ? t("wallets.transfer.maxLabel") : t("wallets.transfer.chipLabel", { pct }));

/**
 * Step "Amount": one token with its amount as the largest thing on screen, or several tokens with an amount each, or everything.
 * Each shows what it is worth, its fee and whether it can go on.
 */
export function SendAssets({ chain, mode, onMode, rows, loading, onToggle, onSelectAll, onDeselectAll, onText, onPreset }: Props) {
  const t = useT();
  const meta = CHAINS[chain];
  const selectable = rows.filter((r) => BigInt(r.balance.amount) > 0n);
  const allSelected = selectable.length > 0 && selectable.every((r) => r.selected);
  // What is missing before the step can go on, in a few words.
  const hint: MessageKey | null =
    selectable.length === 0 || (mode === "all" && !rows.some((r) => r.planned))
      ? "wallets.transfer.nothing"
      : mode !== "all" && !rows.some((r) => r.selected)
        ? "wallets.transfer.pickAsset"
        : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl value={mode} onValueChange={(v) => onMode(v as SendMode)} aria-label={t("wallets.transfer.modes")} width="full" className="sm:w-fit">
          {MODES.map((m) => (
            <SegmentedControlItem key={m.value} value={m.value}>
              {t(m.label)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
        {mode === "multiple" && selectable.length > 1 && (
          <Button type="button" variant="ghost" size="sm" onClick={allSelected ? onDeselectAll : onSelectAll}>
            {allSelected ? t("wallets.transfer.deselectAll") : t("wallets.transfer.selectAll")}
          </Button>
        )}
      </div>

      {mode === "all" && <p className="text-sm text-muted-foreground">{t("wallets.transfer.allNote", { symbol: meta.nativeSymbol })}</p>}

      {loading ? (
        <div className="flex flex-col gap-3" role="status" aria-label={t("wallets.card.loadingBalances")}>
          <Skeleton className="h-9 w-2/3 rounded-full" />
          <Skeleton className="h-44 w-full rounded-2xl" />
        </div>
      ) : mode === "single" ? (
        <SingleAsset chain={chain} rows={rows} onToggle={onToggle} onText={onText} onPreset={onPreset} />
      ) : (
        <ul className="flex flex-col gap-1.5" aria-label={t("wallets.transfer.what")}>
          {rows.map((row) => (
            <AssetItem key={row.balance.asset} chain={chain} mode={mode} row={row} onToggle={onToggle} onText={onText} onPreset={onPreset} />
          ))}
        </ul>
      )}
      {!loading && hint && !(mode === "single" && selectable.length > 1) && <p className="text-sm text-muted-foreground">{t(hint)}</p>}
    </div>
  );
}

/**
 * One token: a compact choice of the token (none when the wallet holds only one), then the amount as the main figure with what it
 * is worth, what is available, the fee and the share chips.
 */
function SingleAsset({ chain, rows, onToggle, onText, onPreset }: { chain: ChainKey; rows: AssetRow[] } & Pick<Props, "onToggle" | "onText" | "onPreset">) {
  const held = rows.filter((r) => BigInt(r.balance.amount) > 0n);
  const row = rows.find((r) => r.selected);
  return (
    <div className="flex flex-col gap-3">
      {held.length > 1 && <AssetPicker chain={chain} held={held} onToggle={onToggle} />}
      {row && <AmountPanel chain={chain} row={row} onText={onText} onPreset={onPreset} />}
    </div>
  );
}

function AssetPicker({ chain, held, onToggle }: { chain: ChainKey; held: AssetRow[]; onToggle: Props["onToggle"] }) {
  const t = useT();
  const name = useId();
  const [search, setSearch] = useState("");
  const searchable = held.length > 6;
  const query = searchable ? search.trim().toLowerCase() : "";
  const visible = held.filter(({ balance: b }) => !query || b.symbol.toLowerCase().includes(query) || b.asset.toLowerCase().includes(query));
  return (
    <div className="@container flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{t("wallets.transfer.pickAsset")}</span>
        {searchable && (
          <span className="text-xs tabular-nums">
            {visible.length} / {held.length}
          </span>
        )}
      </div>
      {searchable && (
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("wallets.transfer.findAsset")}
            aria-label={t("wallets.transfer.findAsset")}
          />
        </InputGroup>
      )}
      <div
        role="radiogroup"
        aria-label={t("wallets.transfer.what")}
        className={cn("grid gap-2", held.length === 2 ? "@xs:grid-cols-2" : "@sm:grid-cols-3", searchable && "-m-1 max-h-64 overflow-y-auto p-1")}
      >
        {visible.map(({ balance: b, selected, sendable, free }) => {
          const amount = free === undefined ? BigInt(b.amount) : sendable;
          const units = formatUnits(amount, b.decimals, 6);
          const label = t(free === undefined ? "wallets.transfer.balanceLabel" : "wallets.transfer.freeLabel");
          const usd = formatUsd(usdOf(b, amount));
          return (
            <label
              key={b.asset}
              className={cn(
                "group relative flex min-w-0 items-center justify-between gap-2 rounded-xl bg-muted/55 p-3 ring-1 ring-inset ring-foreground/5 transition-colors hover:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-ring",
                held.length === 2 ? "@xs:flex-col @xs:items-stretch" : "@sm:flex-col @sm:items-stretch",
                selected && "bg-primary/10 ring-primary/40 hover:bg-primary/15",
              )}
            >
              <input
                type="radio"
                name={name}
                checked={selected}
                onChange={() => {
                  onToggle(b.asset);
                  setSearch("");
                }}
                aria-label={[b.symbol, label, units, usd].join(" ")}
                title={b.symbol}
                className="absolute inset-0 z-10 size-full cursor-pointer opacity-0"
              />
              <span className="flex min-w-0 items-center gap-2">
                <TokenIcon
                  chain={chain}
                  asset={b.asset}
                  symbol={b.symbol}
                  size="lg"
                  className="motion-safe:transition-transform motion-safe:group-hover:scale-110"
                />
                <span className="truncate text-sm font-semibold" title={b.symbol}>
                  {b.symbol}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "order-first flex size-4 shrink-0 items-center justify-center rounded-full ring-1 ring-inset ring-foreground/20",
                    held.length === 2 ? "@xs:order-last @xs:ml-auto" : "@sm:order-last @sm:ml-auto",
                    selected ? "bg-primary text-primary-foreground ring-transparent" : "group-hover:ring-primary",
                  )}
                >
                  {selected && <CheckIcon className="size-3" strokeWidth={3} />}
                </span>
              </span>
              <span className={cn("flex min-w-0 flex-col text-right tabular-nums wrap-anywhere", held.length === 2 ? "@xs:text-left" : "@sm:text-left")}>
                <span className="text-base font-semibold tracking-tight">{units}</span>
                <span className="text-xs text-muted-foreground">
                  {label} · {usd}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {visible.length === 0 && (
        <p role="status" className="py-4 text-center text-sm text-muted-foreground">
          {t("wallets.transfer.noMatchingAssets")}
        </p>
      )}
    </div>
  );
}

function AmountPanel({ chain, row, onText, onPreset }: { chain: ChainKey; row: AssetRow } & Pick<Props, "onText" | "onPreset">) {
  const t = useT();
  const id = useId();
  const meta = CHAINS[chain];
  const { balance: b } = row;
  const bad = row.status === "invalid" || row.status === "above" || row.status === "notFree" || row.status === "fee";
  const usd = row.planned && row.planned.amount > 0n && row.planned.usd !== null ? formatUsd(row.planned.usd) : null;
  return (
    <div className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 flex flex-col gap-3 rounded-2xl border bg-muted/30 p-4 transition-colors not-dark:focus-within:border-foreground/40 has-[[aria-invalid=true]]:border-danger/50">
      <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
        <label htmlFor={`${id}-amount`}>{t("wallets.transfer.youSend")}</label>
        <span className="tabular-nums">
          <Available row={row} /> {b.symbol}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-3 dark:-mx-2 dark:rounded-lg dark:bg-field dark:px-2 dark:py-1.5">
        <input
          id={`${id}-amount`}
          inputMode="decimal"
          value={row.text}
          onChange={(e) => onText(b.asset, e.target.value)}
          placeholder="0"
          autoComplete="off"
          aria-label={t("wallets.transfer.amountOf", { symbol: b.symbol })}
          aria-invalid={bad}
          aria-describedby={`${id}-status`}
          className="min-w-0 flex-1 bg-transparent text-4xl leading-tight font-semibold tracking-tight tabular-nums outline-none placeholder:text-muted-foreground/40 dark:placeholder:text-muted-foreground"
        />
        <span className="inline-flex shrink-0 items-center gap-2 rounded-full border bg-background py-1 pr-3 pl-1 text-sm font-medium">
          <TokenIcon chain={chain} asset={b.asset} symbol={b.symbol} size="sm" />
          {b.symbol}
        </span>
      </div>
      <p className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-sm text-muted-foreground tabular-nums">
        <span>{usd ? `≈ ${usd}` : " "}</span>
        {row.estimate ? (
          <span className="text-xs">
            {t("wallets.transfer.feeOf", { fee: feeText(BigInt(row.estimate.fee), meta.nativeDecimals), symbol: meta.nativeSymbol })}
          </span>
        ) : row.estimating ? (
          <span className="inline-flex items-center gap-1 text-xs">
            <Spinner className="size-3" />
            {t("wallets.transfer.rowChecking")}
          </span>
        ) : null}
      </p>
      <div role="group" aria-label={b.symbol} className="grid grid-cols-4 gap-1.5">
        {[...CHIPS, MAX].map((pct) => (
          <Button
            key={pct}
            type="button"
            variant={row.preset === pct ? "secondary" : "outline"}
            aria-pressed={row.preset === pct}
            aria-label={chipLabel(pct, t)}
            disabled={row.estimating || row.sendable <= 0n}
            onClick={() => onPreset(b.asset, pct)}
            className={cn(row.preset === pct && "ring-1 ring-primary/40")}
          >
            {chipText(pct, t)}
          </Button>
        ))}
      </div>
      {row.preset === MAX && b.asset === NATIVE && row.estimate && row.sendable === BigInt(row.estimate.max) && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {t("wallets.transfer.maxNote", {
            amount: formatUnits(row.sendable, b.decimals, 6),
            symbol: b.symbol,
            fee: feeText(BigInt(row.estimate.fee), meta.nativeDecimals),
          })}
        </p>
      )}
      <RowState id={`${id}-status`} status={row.status} />
    </div>
  );
}

function AssetItem({
  chain,
  mode,
  row,
  onToggle,
  onText,
  onPreset,
}: { chain: ChainKey; mode: SendMode; row: AssetRow } & Pick<Props, "onToggle" | "onText" | "onPreset">) {
  const t = useT();
  const id = useId();
  const meta = CHAINS[chain];
  const { balance: b } = row;
  const empty = BigInt(b.amount) === 0n;
  const picks = mode !== "all";
  // "All" sends every token at its full balance and no coin: the rows show it, they don't ask.
  const involved = mode === "all" ? !empty && b.asset !== NATIVE : row.selected;
  const head = (
    <>
      {picks && <Mark on={row.selected} />}
      <TokenIcon chain={chain} asset={b.asset} symbol={b.symbol} size="lg" />
      <span className="min-w-0 flex-1 truncate font-medium">{b.symbol}</span>
      <span className="flex shrink-0 flex-col items-end tabular-nums">
        <span className="text-sm">
          <Available row={row} />
        </span>
        <span className="text-xs text-muted-foreground">{formatUsd(b.usdValue)}</span>
      </span>
    </>
  );
  const headClass =
    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50";
  return (
    <li
      className={cn(
        "rounded-xl border transition-colors duration-150",
        row.selected && picks ? "border-primary/40 bg-primary/10" : "border-transparent bg-muted/40",
        mode === "all" && (involved ? "bg-muted/50" : "opacity-60"),
      )}
    >
      {picks ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={row.selected}
          disabled={empty}
          onClick={() => onToggle(b.asset)}
          className={cn(headClass, "hover:bg-muted disabled:pointer-events-none disabled:opacity-50")}
        >
          {head}
        </button>
      ) : (
        <div className={headClass}>{head}</div>
      )}
      {involved && picks && (
        <div className="flex flex-col gap-2 px-3 pb-3">
          <Field>
            <FieldLabel htmlFor={`${id}-amount`} className="sr-only">
              {t("wallets.transfer.amountOf", { symbol: b.symbol })}
            </FieldLabel>
            <InputGroup size="xl">
              <InputGroupInput
                id={`${id}-amount`}
                inputMode="decimal"
                value={row.text}
                onChange={(e) => onText(b.asset, e.target.value)}
                placeholder="0.0"
                autoComplete="off"
                aria-invalid={row.status === "invalid" || row.status === "above" || row.status === "notFree" || row.status === "fee"}
                aria-describedby={`${id}-status`}
                className="text-lg tabular-nums md:text-lg"
              />
              <InputGroupAddon align="inline-end" className="text-base text-foreground">
                {b.symbol}
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <div role="group" aria-label={b.symbol} className="flex flex-wrap gap-1.5">
            {[...CHIPS, MAX].map((pct) => (
              <Button
                key={pct}
                type="button"
                size="sm"
                variant={row.preset === pct ? "secondary" : "outline"}
                aria-pressed={row.preset === pct}
                aria-label={chipLabel(pct, t)}
                disabled={row.estimating || row.sendable <= 0n}
                onClick={() => onPreset(b.asset, pct)}
              >
                {chipText(pct, t)}
              </Button>
            ))}
          </div>
          {row.preset === MAX && b.asset === NATIVE && row.estimate && row.sendable === BigInt(row.estimate.max) && (
            <p className="text-xs text-muted-foreground tabular-nums">
              {t("wallets.transfer.maxNote", {
                amount: formatUnits(row.sendable, b.decimals, 6),
                symbol: b.symbol,
                fee: feeText(BigInt(row.estimate.fee), meta.nativeDecimals),
              })}
            </p>
          )}
          <RowFacts id={`${id}-status`} chain={chain} row={row} />
        </div>
      )}
      {involved && !picks && (
        <div className="px-3 pb-2.5">
          <RowFacts id={`${id}-status`} chain={chain} row={row} />
        </div>
      )}
    </li>
  );
}

/** What the wallet holds of a token; with strategies' money on it, the free part first (ADR 0006). */
function Available({ row }: { row: AssetRow }) {
  const t = useT();
  const b = row.balance;
  const amount = formatUnits(b.amount, b.decimals, 6);
  if (row.free === undefined || row.free >= BigInt(b.amount)) return <>{t("wallets.transfer.availableOf", { amount })}</>;
  return <>{t("wallets.transfer.freeOf", { free: formatUnits(row.free, b.decimals, 6), amount })}</>;
}

/** Whether a row can go on, as an icon and a few words. */
function RowState({ id, status }: { id: string; status: RowStatus }) {
  const t = useT();
  const ok = status === "ready";
  const tone = ok ? "text-success" : status === "committed" ? "text-warning" : status === "empty" ? "text-muted-foreground" : "text-danger";
  return (
    <span id={id} className={cn("inline-flex items-center gap-1 text-xs", tone)}>
      {ok ? <CheckIcon className="size-3" aria-hidden="true" /> : status !== "empty" && <CircleAlertIcon className="size-3" aria-hidden="true" />}
      {t(STATUS_TEXT[status])}
    </span>
  );
}

/** The chosen amount's worth, the fee estimate and whether the row is ready: one quiet line under the row. */
function RowFacts({ id, chain, row }: { id: string; chain: ChainKey; row: AssetRow }) {
  const t = useT();
  const meta = CHAINS[chain];
  const usd = row.planned && row.planned.amount > 0n && row.planned.usd !== null ? formatUsd(row.planned.usd) : null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
      {usd && <span>≈ {usd}</span>}
      {row.estimate ? (
        <span>{t("wallets.transfer.feeOf", { fee: feeText(BigInt(row.estimate.fee), meta.nativeDecimals), symbol: meta.nativeSymbol })}</span>
      ) : row.estimating ? (
        <span className="inline-flex items-center gap-1">
          <Spinner className="size-3" />
          {t("wallets.transfer.rowChecking")}
        </span>
      ) : null}
      <span className="ml-auto">
        <RowState id={id} status={row.status} />
      </span>
    </p>
  );
}

/** The square mark of a row that can be picked; the row itself is the button. */
function Mark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
        on && "border-primary bg-primary text-primary-foreground",
      )}
    >
      {on && <CheckIcon className="size-3" />}
    </span>
  );
}
