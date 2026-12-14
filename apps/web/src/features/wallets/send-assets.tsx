import { useId } from "react";
import { CheckIcon, CircleAlertIcon } from "lucide-react";
import { CHAINS, formatUnits, NATIVE, type Balance, type ChainKey, type WithdrawEstimate } from "@diversify/shared";
import { TokenIcon } from "@/components/common/token-icon";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatUsd } from "@/lib/format";
import { useT, type MessageKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CHIPS, feeText, MAX, type Planned, type RowStatus, type SendMode } from "./send-model";

/** One token of the wallet as the What step shows it. */
export interface AssetRow {
  balance: Balance;
  selected: boolean;
  /** The amount field's text. */
  text: string;
  preset: number | null;
  /** The most that can be sent, base units. */
  sendable: bigint;
  estimate: WithdrawEstimate | undefined;
  estimating: boolean;
  planned: Planned | null;
  status: RowStatus;
}

const STATUS_TEXT: Record<RowStatus, MessageKey> = {
  ready: "wallets.transfer.rowReady",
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

/** Step "What": one token, several with an amount each, or everything; the amount, its fee and whether it can go on. */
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
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        value={mode}
        onValueChange={(v) => v && onMode(v as SendMode)}
        aria-label={t("wallets.transfer.modes")}
        className="w-full"
      >
        {MODES.map((m) => (
          <ToggleGroupItem
            key={m.value}
            value={m.value}
            className="h-9 flex-1 text-sm data-[state=on]:bg-primary/10 data-[state=on]:font-medium data-[state=on]:text-foreground"
          >
            {t(m.label)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>

      {mode === "all" && <p className="text-sm text-muted-foreground">{t("wallets.transfer.allNote", { symbol: meta.nativeSymbol })}</p>}
      {mode === "multiple" && selectable.length > 1 && (
        <div className="flex items-center justify-end">
          <Button type="button" variant="ghost" size="sm" onClick={allSelected ? onDeselectAll : onSelectAll}>
            {allSelected ? t("wallets.transfer.deselectAll") : t("wallets.transfer.selectAll")}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-6" role="status" aria-label={t("wallets.card.loadingBalances")}>
          <Spinner />
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5" role={mode === "single" ? "radiogroup" : undefined} aria-label={t("wallets.transfer.what")}>
          {rows.map((row) => (
            <AssetItem key={row.balance.asset} chain={chain} mode={mode} row={row} onToggle={onToggle} onText={onText} onPreset={onPreset} />
          ))}
        </ul>
      )}
      {!loading && hint && <p className="text-sm text-muted-foreground">{t(hint)}</p>}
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
      {picks && <Mark mode={mode} on={row.selected} />}
      <TokenIcon chain={chain} asset={b.asset} symbol={b.symbol} size="sm" />
      <span className="min-w-0 flex-1 truncate font-medium">{b.symbol}</span>
      <span className="flex shrink-0 flex-col items-end tabular-nums">
        <span className="text-sm">{t("wallets.transfer.availableOf", { amount: formatUnits(b.amount, b.decimals, 6) })}</span>
        <span className="text-xs text-muted-foreground">{formatUsd(b.usdValue)}</span>
      </span>
    </>
  );
  const headClass =
    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50";
  return (
    <li
      className={cn(
        "rounded-lg border",
        row.selected && picks ? "border-primary/40 bg-primary/5" : "border-transparent",
        mode === "all" && (involved ? "bg-muted/50" : "opacity-60"),
      )}
    >
      {picks ? (
        <button
          type="button"
          role={mode === "single" ? "radio" : "checkbox"}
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
            <InputGroup className="h-11">
              <InputGroupInput
                id={`${id}-amount`}
                inputMode="decimal"
                value={row.text}
                onChange={(e) => onText(b.asset, e.target.value)}
                placeholder="0.0"
                autoComplete="off"
                aria-invalid={row.status === "invalid" || row.status === "above" || row.status === "fee"}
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
                size="xs"
                variant={row.preset === pct ? "secondary" : "outline"}
                aria-pressed={row.preset === pct}
                aria-label={pct === MAX ? t("wallets.transfer.maxLabel") : t("wallets.transfer.chipLabel", { pct })}
                disabled={row.estimating || row.sendable <= 0n}
                onClick={() => onPreset(b.asset, pct)}
              >
                {pct === MAX ? t("wallets.withdraw.max") : t("wallets.transfer.chip", { pct })}
              </Button>
            ))}
          </div>
          {row.preset === MAX && b.asset === NATIVE && row.estimate && (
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

/** The chosen amount's worth, the fee estimate and whether the row is ready: one quiet line under the row. */
function RowFacts({ id, chain, row }: { id: string; chain: ChainKey; row: AssetRow }) {
  const t = useT();
  const meta = CHAINS[chain];
  const ok = row.status === "ready";
  const usd = row.planned && row.planned.amount > 0n && row.planned.usd !== null ? formatUsd(row.planned.usd) : null;
  return (
    <p id={id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
      {usd && <span>≈ {usd}</span>}
      {row.estimate ? (
        <span>{t("wallets.transfer.feeOf", { fee: feeText(BigInt(row.estimate.fee), meta.nativeDecimals), symbol: meta.nativeSymbol })}</span>
      ) : row.estimating ? (
        <span className="inline-flex items-center gap-1">
          <Spinner className="size-3" />
          {t("wallets.transfer.rowChecking")}
        </span>
      ) : null}
      <span className={cn("ml-auto inline-flex items-center gap-1", ok ? "text-success" : row.status === "empty" ? "text-muted-foreground" : "text-danger")}>
        {ok ? <CheckIcon className="size-3" aria-hidden="true" /> : row.status !== "empty" && <CircleAlertIcon className="size-3" aria-hidden="true" />}
        {t(STATUS_TEXT[row.status])}
      </span>
    </p>
  );
}

/** The round or square mark of a row that can be picked; the row itself is the button. */
function Mark({ mode, on }: { mode: SendMode; on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-4 shrink-0 items-center justify-center border border-input",
        mode === "single" ? "rounded-full" : "rounded-[4px]",
        on && "border-primary bg-primary text-primary-foreground",
      )}
    >
      {on && (mode === "single" ? <span className="size-1.5 rounded-full bg-primary-foreground" /> : <CheckIcon className="size-3" />)}
    </span>
  );
}
