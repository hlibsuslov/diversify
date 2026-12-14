import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowDownUpIcon, ArrowUpIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { CHAINS, StockProvider, TRUSTED_RANK_MAX, type ChainKey, type TradingStatus } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useDebounced } from "@/hooks/use-debounced";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { formatCompactUsd, formatUsd } from "@/lib/format";
import { useT, type MessageKey, type Translate } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { TRADING_STATUSES } from "./availability";
import { SORTS, type MaxRisk, type SortDir, type SortKey, type TokenFilters } from "./use-token-filters";

const ANY = "any";

const LIQUIDITY_STEPS = [10_000, 100_000, 1_000_000, 10_000_000];
const VOLUME_STEPS = [10_000, 100_000, 1_000_000];
const CHAIN_CHOICES = ORDERED_CHAIN_KEYS.filter((k) => k !== "mock");

const RISK_OPTIONS: { value: MaxRisk; label: MessageKey }[] = [
  { value: "low", label: "tokens.filters.riskLow" },
  { value: "medium", label: "tokens.filters.riskMedium" },
  { value: "high", label: "tokens.filters.riskHigh" },
];

const shortChain = (chain: ChainKey) => CHAINS[chain].name.replace(" (testnet)", "").replace("BNB Smart Chain", "BNB Chain");

const ISSUERS = StockProvider.options;

/** A heading tied to the control below it, so a screen reader announces "Chain, group" rather than a bare set of buttons. */
function useHeading() {
  const id = useId();
  return {
    id,
    heading: (text: string) => (
      <span id={id} className="text-xs font-medium text-muted-foreground">
        {text}
      </span>
    ),
  };
}

/** The toggle's own lit state is primary-on-tint, which falls short of AA contrast on the dark popover, so the lit choice keeps normal text and shows itself by border and tint. */
function Choice({ className, ...props }: React.ComponentProps<typeof ToggleGroupItem>) {
  return (
    <ToggleGroupItem className={cn("data-[state=on]:border-primary data-[state=on]:bg-primary/15 data-[state=on]:text-foreground", className)} {...props} />
  );
}

/** One choice out of a few, as a row of toggles that wraps. Picking the lit one again changes nothing. */
function ChoiceGroup({
  title,
  value,
  onChange,
  children,
  className,
}: {
  title: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  className?: string;
}) {
  const { id, heading } = useHeading();
  return (
    <div className="flex flex-col gap-2">
      {heading(title)}
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={1.5}
        value={value}
        onValueChange={(v) => v && onChange(v)}
        aria-labelledby={id}
        className={className ?? "w-full flex-wrap"}
      >
        {children}
      </ToggleGroup>
    </div>
  );
}

function CheckRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Label className="min-h-8 cursor-pointer gap-3 font-normal">
      <Checkbox checked={checked} onCheckedChange={(c) => onChange(c === true)} />
      {label}
    </Label>
  );
}

interface FiltersPanelProps {
  filters: TokenFilters;
  tags: string[];
  /** Filters set in the panel; the trigger shows it as a badge. */
  count: number;
  /** Tokens matching right now, for the confirm button. */
  total: number | undefined;
  onChange: (patch: Partial<TokenFilters>) => void;
  onReset: () => void;
  triggerRef: React.Ref<HTMLButtonElement>;
}

/** Everything except the search box, in one popover: grouped, one change applies at once, and the button underneath says how many tokens that leaves. */
function FiltersPanel({ filters, tags, count, total, onChange, onReset, triggerRef }: FiltersPanelProps) {
  const t = useT();
  const showOnly = useHeading();
  const availability = useHeading();
  /** A number above zero sets the amount; anything else (blank, text, zero) takes the filter off. */
  const commitAmount = (text: string) => {
    const n = Number(text.replace(",", ".").trim());
    const amountUsd = Number.isFinite(n) && n > 0 ? n : undefined;
    if (amountUsd !== filters.amountUsd) onChange({ amountUsd });
  };
  const volume = String(filters.minVolume24hUsd ?? ANY);
  const liquidity = String(filters.minLiquidityUsd ?? ANY);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button ref={triggerRef} variant="outline" aria-label={count > 0 ? t("tokens.filters.buttonActive", { count }) : undefined}>
          <SlidersHorizontalIcon data-icon="inline-start" />
          {t("tokens.filters.button")}
          {count > 0 && (
            <Badge className="h-4.5 min-w-4.5 rounded-full px-1 tabular-nums" aria-hidden="true">
              {count}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-[min(26rem,calc(100vw-1.5rem))] gap-0 overflow-hidden p-0"
        aria-label={t("tokens.filters.label")}
      >
        <div className="flex items-center justify-between gap-2 border-b py-2 pr-2.5 pl-4">
          <span className="font-medium">{t("tokens.filters.button")}</span>
          <Button variant="ghost" size="sm" disabled={count === 0} onClick={onReset}>
            {t("tokens.filters.reset")}
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4">
          <ChoiceGroup
            title={t("tokens.filters.assetClass")}
            value={filters.assetClass}
            onChange={(v) => onChange({ assetClass: v as TokenFilters["assetClass"] })}
            className="w-full"
          >
            <Choice value="all" className="flex-1">
              {t("tokens.filters.all")}
            </Choice>
            <Choice value="crypto" className="flex-1">
              {t("tokens.filters.crypto")}
            </Choice>
            <Choice value="stock" className="flex-1">
              {t("tokens.filters.stocks")}
            </Choice>
          </ChoiceGroup>

          <ChoiceGroup
            title={t("tokens.filters.chain")}
            value={filters.chain ?? ANY}
            onChange={(v) => onChange({ chain: v === ANY ? undefined : (v as ChainKey) })}
          >
            <Choice value={ANY}>{t("tokens.filters.all")}</Choice>
            {CHAIN_CHOICES.map((chain) => (
              <Choice key={chain} value={chain}>
                <ChainIcon chain={chain} size={14} />
                {shortChain(chain)}
              </Choice>
            ))}
          </ChoiceGroup>

          {filters.assetClass !== "crypto" && (
            <ChoiceGroup
              title={t("tokens.filters.issuer")}
              value={filters.issuer ?? ANY}
              onChange={(v) => onChange({ issuer: v === ANY ? undefined : (v as StockProvider) })}
            >
              <Choice value={ANY}>{t("tokens.filters.all")}</Choice>
              {ISSUERS.map((issuer) => (
                <Choice key={issuer} value={issuer}>
                  {PROVIDER_NAME[issuer]}
                </Choice>
              ))}
            </ChoiceGroup>
          )}

          <div role="group" aria-labelledby={availability.id} className="flex flex-col gap-1">
            {availability.heading(t("tokens.filters.availability"))}
            <CheckRow label={t("tokens.filters.availableToBuy")} checked={filters.availableToBuy} onChange={(availableToBuy) => onChange({ availableToBuy })} />
            <CheckRow
              label={t("tokens.filters.availableToSell")}
              checked={filters.availableToSell}
              onChange={(availableToSell) => onChange({ availableToSell })}
            />
            <div className="mt-1 flex flex-col gap-1.5">
              <Label htmlFor="f-amount" className="text-xs font-normal text-muted-foreground">
                {t("tokens.filters.amount")}
              </Label>
              <Input
                // Keyed by the applied value, so clearing the filter elsewhere empties the box.
                key={filters.amountUsd ?? "none"}
                id="f-amount"
                inputMode="decimal"
                placeholder={t("tokens.filters.amountPlaceholder")}
                defaultValue={filters.amountUsd ?? ""}
                aria-describedby="f-availability-note"
                onBlur={(e) => commitAmount(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && commitAmount(e.currentTarget.value)}
              />
            </div>
            <div className="mt-2 flex flex-col gap-1.5">
              <Label htmlFor="f-status" className="text-xs font-normal text-muted-foreground">
                {t("tokens.filters.tradingStatus")}
              </Label>
              <Select value={filters.tradingStatus ?? ANY} onValueChange={(v) => onChange({ tradingStatus: v === ANY ? undefined : (v as TradingStatus) })}>
                <SelectTrigger id="f-status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={ANY}>{t("tokens.filters.any")}</SelectItem>
                    {TRADING_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {t(`tokens.availability.state.${status}`)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <p id="f-availability-note" className="mt-1 text-xs text-muted-foreground">
              {t("tokens.filters.availabilityNote")}
            </p>
          </div>

          <div role="group" aria-labelledby={showOnly.id} className="flex flex-col gap-1">
            {showOnly.heading(t("tokens.filters.showOnly"))}
            <CheckRow label={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })} checked={filters.trusted} onChange={(trusted) => onChange({ trusted })} />
            <CheckRow label={t("tokens.filters.verifiedOnly")} checked={filters.verified} onChange={(verified) => onChange({ verified })} />
            <CheckRow label={t("tokens.filters.favoritesOnly")} checked={filters.favorite} onChange={(favorite) => onChange({ favorite })} />
          </div>

          <ChoiceGroup
            title={t("tokens.filters.maxRisk")}
            value={filters.maxRisk ?? ANY}
            onChange={(v) => onChange({ maxRisk: v === ANY ? undefined : (v as MaxRisk) })}
          >
            <Choice value={ANY}>{t("tokens.filters.any")}</Choice>
            {RISK_OPTIONS.map((o) => (
              <Choice key={o.value} value={o.value}>
                {t(o.label)}
              </Choice>
            ))}
          </ChoiceGroup>

          <ChoiceGroup
            title={t("tokens.filters.minLiquidity")}
            value={liquidity}
            onChange={(v) => onChange({ minLiquidityUsd: v === ANY ? undefined : Number(v) })}
          >
            <Choice value={ANY}>{t("tokens.filters.any")}</Choice>
            {LIQUIDITY_STEPS.map((n) => (
              <Choice key={n} value={String(n)} className="tabular-nums">
                {t("tokens.filters.atLeast", { amount: formatCompactUsd(n) })}
              </Choice>
            ))}
          </ChoiceGroup>

          <ChoiceGroup title={t("tokens.filters.minVolume")} value={volume} onChange={(v) => onChange({ minVolume24hUsd: v === ANY ? undefined : Number(v) })}>
            <Choice value={ANY}>{t("tokens.filters.any")}</Choice>
            {VOLUME_STEPS.map((n) => (
              <Choice key={n} value={String(n)} className="tabular-nums">
                {t("tokens.filters.atLeast", { amount: formatCompactUsd(n) })}
              </Choice>
            ))}
          </ChoiceGroup>

          {tags.length > 0 && (
            <div className="flex flex-col gap-2">
              <Label htmlFor="f-tag" className="text-xs font-medium text-muted-foreground">
                {t("tokens.filters.tag")}
              </Label>
              <Select value={filters.tag ?? ANY} onValueChange={(v) => onChange({ tag: v === ANY ? undefined : v })}>
                <SelectTrigger id="f-tag" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={ANY}>{t("tokens.filters.allTags")}</SelectItem>
                    {tags.map((tag) => (
                      <SelectItem key={tag} value={tag}>
                        {tag}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="border-t p-3">
          <PopoverClose asChild>
            <Button className="w-full tabular-nums" size="lg">
              {total === undefined ? t("tokens.filters.button") : t.plural("tokens.filters.show", total)}
            </Button>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}

interface Chip {
  key: string;
  label: string;
  remove: Partial<TokenFilters>;
}

/** One chip per filter in use, worded so it reads on its own: "Chain: Solana", "Liquidity ≥ $100K". */
function activeChips(f: TokenFilters, t: Translate): Chip[] {
  const named = (name: MessageKey, value: string) => t("tokens.filters.chip", { name: t(name), value });
  const chips: Chip[] = [];
  if (f.assetClass !== "all")
    chips.push({
      key: "class",
      label: named("tokens.filters.assetClass", t(f.assetClass === "stock" ? "tokens.filters.stocks" : "tokens.filters.crypto")),
      remove: { assetClass: "all" },
    });
  if (f.chain) chips.push({ key: "chain", label: named("tokens.filters.chain", shortChain(f.chain)), remove: { chain: undefined } });
  if (f.trusted) chips.push({ key: "top", label: t("tokens.filters.topChip", { n: TRUSTED_RANK_MAX }), remove: { trusted: false } });
  if (f.verified) chips.push({ key: "verified", label: t("tokens.filters.verified"), remove: { verified: false } });
  if (f.favorite) chips.push({ key: "favorite", label: t("tokens.filters.favorites"), remove: { favorite: false } });
  if (f.maxRisk)
    chips.push({
      key: "risk",
      label: named("tokens.filters.maxRisk", t(RISK_OPTIONS.find((o) => o.value === f.maxRisk)!.label)),
      remove: { maxRisk: undefined },
    });
  if (f.minLiquidityUsd)
    chips.push({
      key: "liq",
      label: t("tokens.filters.liquidityAtLeast", { amount: formatCompactUsd(f.minLiquidityUsd) }),
      remove: { minLiquidityUsd: undefined },
    });
  if (f.minVolume24hUsd)
    chips.push({
      key: "vol",
      label: t("tokens.filters.volumeAtLeast", { amount: formatCompactUsd(f.minVolume24hUsd) }),
      remove: { minVolume24hUsd: undefined },
    });
  if (f.tag) chips.push({ key: "tag", label: named("tokens.filters.tag", f.tag), remove: { tag: undefined } });
  if (f.issuer) chips.push({ key: "issuer", label: named("tokens.filters.issuer", PROVIDER_NAME[f.issuer]), remove: { issuer: undefined } });
  if (f.availableToBuy) chips.push({ key: "buy", label: t("tokens.filters.availableToBuy"), remove: { availableToBuy: false } });
  if (f.availableToSell) chips.push({ key: "sell", label: t("tokens.filters.availableToSell"), remove: { availableToSell: false } });
  if (f.amountUsd) chips.push({ key: "amount", label: t("tokens.filters.amountChip", { amount: formatUsd(f.amountUsd) }), remove: { amountUsd: undefined } });
  if (f.tradingStatus)
    chips.push({
      key: "status",
      label: named("tokens.filters.tradingStatus", t(`tokens.availability.state.${f.tradingStatus}`)),
      remove: { tradingStatus: undefined },
    });
  return chips;
}

interface TokenFilterBarProps {
  filters: TokenFilters;
  tags: string[];
  /** Everything in use, the search text included. */
  activeCount: number;
  /** Filters in the panel, for the badge on its button. */
  panelCount: number;
  /** Tokens matching the current filters. */
  total: number | undefined;
  onChange: (patch: Partial<TokenFilters>) => void;
  onClear: () => void;
}

export function TokenFilterBar({ filters, tags, activeCount, panelCount, total, onChange, onClear }: TokenFilterBarProps) {
  const t = useT();
  const [search, setSearch] = useState(filters.q);
  const debounced = useDebounced(search, 250);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chipsRef = useRef<HTMLUListElement>(null);
  const refocus = useRef<number | null>(null);
  const chips = activeChips(filters, t);

  useEffect(() => {
    if (debounced !== filters.q) onChange({ q: debounced });
    // Only the debounced text should push to the URL, so filters is deliberately not a dependency.
  }, [debounced]);

  useEffect(() => {
    // Keep the box in sync when filters are cleared or restored from the URL.
    setSearch(filters.q);
  }, [filters.q]);

  // A removed chip takes keyboard focus with it; hand it to the chip that slid into its place, or to the Filters button when none are left.
  useEffect(() => {
    const at = refocus.current;
    if (at === null) return;
    refocus.current = null;
    const buttons = chipsRef.current?.querySelectorAll<HTMLButtonElement>("button");
    (buttons && buttons.length > 0 ? buttons[Math.min(at, buttons.length - 1)] : triggerRef.current)?.focus();
  }, [chips.length]);

  const resetPanel = () =>
    onChange({
      assetClass: "all",
      chain: undefined,
      trusted: false,
      verified: false,
      favorite: false,
      maxRisk: undefined,
      minLiquidityUsd: undefined,
      minVolume24hUsd: undefined,
      tag: undefined,
      issuer: undefined,
      availableToBuy: false,
      availableToSell: false,
      amountUsd: undefined,
      tradingStatus: undefined,
    });
  const flip: SortDir = filters.dir === "asc" ? "desc" : "asc";
  const DirIcon = filters.dir === "asc" ? ArrowUpIcon : ArrowDownIcon;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2" role="search" aria-label={t("tokens.filters.label")}>
        <InputGroup className="w-full sm:w-80">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            placeholder={t("tokens.filters.searchPlaceholder")}
            aria-label={t("tokens.filters.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
        <FiltersPanel filters={filters} tags={tags} count={panelCount} total={total} onChange={onChange} onReset={resetPanel} triggerRef={triggerRef} />
        {/* The table headers sort on wide screens; narrow ones hide most columns, so the choice moves here. */}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none lg:hidden">
          <Select value={filters.sort} onValueChange={(v) => onChange({ sort: v as SortKey })}>
            <SelectTrigger aria-label={t("tokens.filters.sortBy")} className="min-w-0 flex-1 sm:w-52 sm:flex-none">
              <ArrowDownUpIcon className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-left">
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {SORTS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`tokens.filters.sort.${k}`)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="icon"
            title={t(filters.dir === "desc" ? "tokens.filters.sortToAsc" : "tokens.filters.sortToDesc")}
            aria-label={t(filters.dir === "desc" ? "tokens.filters.sortToAsc" : "tokens.filters.sortToDesc")}
            onClick={() => onChange({ dir: flip })}
          >
            <DirIcon />
          </Button>
        </div>
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <ul ref={chipsRef} aria-label={t("tokens.filters.activeFilters")} className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip, i) => (
              <li key={chip.key} className="max-w-full">
                <button
                  type="button"
                  aria-label={t("tokens.filters.removeChip", { label: chip.label })}
                  onClick={() => {
                    refocus.current = i;
                    onChange(chip.remove);
                  }}
                  className="group/chip inline-flex h-7 max-w-full items-center gap-1 rounded-full border border-border bg-secondary pr-1.5 pl-3 text-xs text-secondary-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="truncate">{chip.label}</span>
                  <XIcon className="size-3.5 shrink-0 text-muted-foreground group-hover/chip:text-foreground" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {activeCount > 0 && (
            <Button variant="ghost" size="sm" onClick={onClear}>
              {t.plural("tokens.filters.clear", activeCount)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
