import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowDownUpIcon, ArrowUpIcon, SearchIcon } from "lucide-react";
import { CHAINS, StockProvider, TRUSTED_RANK_MAX, type ChainKey, type TradingStatus } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ClearGroupButton, FilterChips, FilterChoice, FilterChoices, FilterPanel, FilterSection, type FilterChip } from "@/components/common/filter-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDebounced } from "@/hooks/use-debounced";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { formatCompactUsd, formatUsd, formatUsdWhole } from "@/lib/format";
import { useT, type MessageKey, type Translate } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { TRADING_STATUSES } from "./availability";
import { SORTS, type MaxRisk, type SortDir, type SortKey, type FilterChange, type TokenFilters } from "./use-token-filters";

const ANY = "any";

/** Thresholds in USD. The server keeps a token when its exact figure is at least the step (≥, so $10,000.00 passes ≥ $10K). */
export const LIQUIDITY_STEPS = [10_000, 100_000, 1_000_000, 10_000_000];
export const VOLUME_STEPS = [10_000, 100_000, 1_000_000];
const CHAIN_CHOICES = ORDERED_CHAIN_KEYS.filter((k) => k !== "mock");
/** Past this many tags the group gets a search box, so the panel never needs a second scrolling list. */
const TAG_SEARCH_FROM = 8;

const RISK_OPTIONS: { value: MaxRisk; label: MessageKey }[] = [
  { value: "low", label: "tokens.filters.riskLow" },
  { value: "medium", label: "tokens.filters.riskMedium" },
  { value: "high", label: "tokens.filters.riskHigh" },
];

/** A threshold as its chip says it: the short form for the panel's own steps, the exact figure for any other (an old or hand-made link), which the short form could round away. */
const thresholdText = (n: number, steps: number[]) => (steps.includes(n) ? formatCompactUsd(n) : formatUsd(n));

const shortChain = (chain: ChainKey) => CHAINS[chain].name.replace(" (testnet)", "").replace("BNB Smart Chain", "BNB Chain");

const ISSUERS = StockProvider.options;

/** Everything the panel holds taken off: what Reset does. The search box and the sort stay. */
const PANEL_CLEARED: Partial<TokenFilters> = {
  assetClass: "all",
  chain: undefined,
  issuer: undefined,
  favorite: false,
  trusted: false,
  verified: false,
  minLiquidityUsd: undefined,
  minVolume24hUsd: undefined,
  maxRisk: undefined,
  tag: undefined,
  availableToBuy: false,
  availableToSell: false,
  amountUsd: undefined,
  tradingStatus: undefined,
};

/** A yes/no filter. It flips what the URL holds, not what was drawn (see FilterChange). */
function CheckRow({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <Label className="min-h-8 cursor-pointer gap-3 font-normal">
      <Checkbox checked={checked} onCheckedChange={onToggle} />
      {label}
    </Label>
  );
}

/** Tags as one wrapping row of choices, with a search box once there are many; the chosen tag stays in view whatever is typed. */
function TagChoices({ tags, value, onChange }: { tags: string[]; value: string | undefined; onChange: (tag: string | undefined) => void }) {
  const t = useT();
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const shown = needle ? tags.filter((tag) => tag.toLowerCase().includes(needle) || tag === value) : tags;
  return (
    <div className="flex flex-col gap-2">
      {tags.length > TAG_SEARCH_FROM && (
        <InputGroup size="sm">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t("tokens.filters.tagSearch")}
            placeholder={t("tokens.filters.tagSearch")}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
      )}
      <FilterChoices title={t("tokens.filters.tag")} value={value ?? ANY} onChange={(v) => onChange(v === ANY ? undefined : v)}>
        <FilterChoice value={ANY}>{t("tokens.filters.allTags")}</FilterChoice>
        {shown.map((tag) => (
          <FilterChoice key={tag} value={tag} className="max-w-full">
            <span className="truncate">{tag}</span>
          </FilterChoice>
        ))}
      </FilterChoices>
      {needle && shown.length === 0 && <p className="text-xs text-muted-foreground">{t("tokens.filters.noTag", { query: search.trim() })}</p>}
    </div>
  );
}

interface FiltersPanelProps {
  filters: TokenFilters;
  tags: string[];
  /** Conditions set in the panel; the button shows it as a badge. */
  count: number;
  /** Tokens matching right now, for the results button; undefined while it is not known. */
  total: number | undefined;
  /** The count on hand belongs to the previous conditions: the new one is still on its way. */
  counting: boolean;
  onChange: (change: FilterChange) => void;
  /** Puts back the conditions the panel was opened with. */
  onRestore: (search: string) => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

/**
 * Everything except the search box, grouped by task (what to list, a shortlist, market size, contract checks, tags,
 * availability). A choice applies at once, so the list behind and the results button count it; "Undo changes" puts back
 * what was in use when the panel opened, and closing the panel (Escape, outside, the results button) keeps what is set.
 */
function FiltersPanel({ filters, tags, count, total, counting, onChange, onRestore, triggerRef }: FiltersPanelProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const amountId = useId();
  const statusNote = useId();
  /** A number above zero sets the amount; anything else (blank, text, zero) takes the filter off. */
  const commitAmount = (text: string) => {
    const n = Number(text.replace(",", ".").trim());
    const amountUsd = Number.isFinite(n) && n > 0 ? n : undefined;
    if (amountUsd !== filters.amountUsd) onChange({ amountUsd });
  };
  const changed = opened !== null && filterSignature(opened) !== filterSignature(window.location.search);

  return (
    <FilterPanel
      title={t("tokens.filters.label")}
      count={count}
      open={open}
      onOpenChange={(next) => {
        if (next) setOpened(window.location.search);
        setOpen(next);
      }}
      onReset={() => onChange(PANEL_CLEARED)}
      triggerRef={triggerRef}
      footer={
        <>
          <Button variant="outline" disabled={!changed} onClick={() => opened !== null && onRestore(opened)}>
            {t("tokens.filters.undo")}
          </Button>
          <Button className="min-w-40 flex-1 tabular-nums" aria-live="polite" onClick={() => setOpen(false)}>
            {counting ? t("tokens.filters.counting") : total === undefined ? t("tokens.filters.showResults") : t.plural("tokens.filters.show", total)}
          </Button>
        </>
      }
    >
      <FilterSection
        title={t("tokens.filters.groupAsset")}
        action={
          <ClearGroupButton
            group={t("tokens.filters.groupAsset")}
            active={filters.assetClass !== "all" || Boolean(filters.chain) || Boolean(filters.issuer)}
            onClear={() => onChange({ assetClass: "all", chain: undefined, issuer: undefined })}
          />
        }
      >
        <FilterChoices
          title={t("tokens.filters.assetClass")}
          value={filters.assetClass}
          // Crypto has no issuers: leaving one set would match nothing and hide the reason with the issuer row.
          onChange={(v) => onChange({ assetClass: v as TokenFilters["assetClass"], ...(v === "crypto" && { issuer: undefined }) })}
          className="w-full"
        >
          <FilterChoice value="all" className="flex-1">
            {t("tokens.filters.all")}
          </FilterChoice>
          <FilterChoice value="crypto" className="flex-1">
            {t("tokens.filters.crypto")}
          </FilterChoice>
          <FilterChoice value="stock" className="flex-1">
            {t("tokens.filters.stocks")}
          </FilterChoice>
        </FilterChoices>

        <FilterChoices
          title={t("tokens.filters.chain")}
          value={filters.chain ?? ANY}
          onChange={(v) => onChange({ chain: v === ANY ? undefined : (v as ChainKey) })}
        >
          <FilterChoice value={ANY}>{t("tokens.filters.allChains")}</FilterChoice>
          {CHAIN_CHOICES.map((chain) => (
            <FilterChoice key={chain} value={chain}>
              <ChainIcon chain={chain} size={14} />
              {shortChain(chain)}
            </FilterChoice>
          ))}
        </FilterChoices>

        {(filters.assetClass !== "crypto" || filters.issuer) && (
          <FilterChoices
            title={t("tokens.filters.issuer")}
            value={filters.issuer ?? ANY}
            onChange={(v) => onChange({ issuer: v === ANY ? undefined : (v as StockProvider) })}
          >
            <FilterChoice value={ANY}>{t("tokens.filters.allIssuers")}</FilterChoice>
            {ISSUERS.map((issuer) => (
              <FilterChoice key={issuer} value={issuer}>
                {PROVIDER_NAME[issuer]}
              </FilterChoice>
            ))}
          </FilterChoices>
        )}
      </FilterSection>

      <FilterSection
        title={t("tokens.filters.showOnly")}
        action={
          <ClearGroupButton
            group={t("tokens.filters.showOnly")}
            active={filters.favorite || filters.trusted || filters.verified}
            onClear={() => onChange({ favorite: false, trusted: false, verified: false })}
          />
        }
      >
        <div className="-mt-1 flex flex-col gap-1">
          <CheckRow label={t("tokens.filters.favoritesOnly")} checked={filters.favorite} onToggle={() => onChange((cur) => ({ favorite: !cur.favorite }))} />
          <CheckRow
            label={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}
            checked={filters.trusted}
            onToggle={() => onChange((cur) => ({ trusted: !cur.trusted }))}
          />
          <CheckRow label={t("tokens.filters.verifiedOnly")} checked={filters.verified} onToggle={() => onChange((cur) => ({ verified: !cur.verified }))} />
        </div>
      </FilterSection>

      <FilterSection
        title={t("tokens.filters.groupMarket")}
        note={t("tokens.filters.thresholdNote")}
        action={
          <ClearGroupButton
            group={t("tokens.filters.groupMarket")}
            active={Boolean(filters.minLiquidityUsd || filters.minVolume24hUsd)}
            onClear={() => onChange({ minLiquidityUsd: undefined, minVolume24hUsd: undefined })}
          />
        }
      >
        <FilterChoices
          title={t("tokens.filters.minLiquidity")}
          value={String(filters.minLiquidityUsd ?? ANY)}
          onChange={(v) => onChange({ minLiquidityUsd: v === ANY ? undefined : Number(v) })}
        >
          <FilterChoice value={ANY}>{t("tokens.filters.any")}</FilterChoice>
          {LIQUIDITY_STEPS.map((n) => (
            <FilterChoice key={n} value={String(n)} className="tabular-nums" title={t("tokens.filters.atLeastFull", { amount: formatUsdWhole(n) })}>
              {t("tokens.filters.atLeast", { amount: formatCompactUsd(n) })}
            </FilterChoice>
          ))}
        </FilterChoices>
        <FilterChoices
          title={t("tokens.filters.minVolume")}
          value={String(filters.minVolume24hUsd ?? ANY)}
          onChange={(v) => onChange({ minVolume24hUsd: v === ANY ? undefined : Number(v) })}
        >
          <FilterChoice value={ANY}>{t("tokens.filters.any")}</FilterChoice>
          {VOLUME_STEPS.map((n) => (
            <FilterChoice key={n} value={String(n)} className="tabular-nums" title={t("tokens.filters.atLeastFull", { amount: formatUsdWhole(n) })}>
              {t("tokens.filters.atLeast", { amount: formatCompactUsd(n) })}
            </FilterChoice>
          ))}
        </FilterChoices>
      </FilterSection>

      <FilterSection
        title={t("tokens.filters.maxRisk")}
        note={t("tokens.filters.riskNote")}
        action={<ClearGroupButton group={t("tokens.filters.maxRisk")} active={Boolean(filters.maxRisk)} onClear={() => onChange({ maxRisk: undefined })} />}
      >
        <FilterChoices
          title={t("tokens.filters.riskAllowed")}
          value={filters.maxRisk ?? ANY}
          onChange={(v) => onChange({ maxRisk: v === ANY ? undefined : (v as MaxRisk) })}
        >
          <FilterChoice value={ANY}>{t("tokens.filters.riskAny")}</FilterChoice>
          {RISK_OPTIONS.map((o) => (
            <FilterChoice key={o.value} value={o.value}>
              {t(o.label)}
            </FilterChoice>
          ))}
        </FilterChoices>
      </FilterSection>

      <FilterSection
        title={t("tokens.filters.tags")}
        note={tags.length === 0 ? t("tokens.filters.noTags") : undefined}
        action={<ClearGroupButton group={t("tokens.filters.tags")} active={Boolean(filters.tag)} onClear={() => onChange({ tag: undefined })} />}
      >
        {tags.length > 0 && <TagChoices tags={tags} value={filters.tag} onChange={(tag) => onChange({ tag })} />}
      </FilterSection>

      <FilterSection
        title={t("tokens.filters.availability")}
        note={t("tokens.filters.availabilityNote")}
        noteId={statusNote}
        action={
          <ClearGroupButton
            group={t("tokens.filters.availability")}
            active={filters.availableToBuy || filters.availableToSell || Boolean(filters.amountUsd) || Boolean(filters.tradingStatus)}
            onClear={() => onChange({ availableToBuy: false, availableToSell: false, amountUsd: undefined, tradingStatus: undefined })}
          />
        }
      >
        <div className="-mt-1 flex flex-col gap-1">
          <CheckRow
            label={t("tokens.filters.availableToBuy")}
            checked={filters.availableToBuy}
            onToggle={() => onChange((cur) => ({ availableToBuy: !cur.availableToBuy }))}
          />
          <CheckRow
            label={t("tokens.filters.availableToSell")}
            checked={filters.availableToSell}
            onToggle={() => onChange((cur) => ({ availableToSell: !cur.availableToSell }))}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={amountId} className="text-xs font-medium text-muted-foreground">
            {t("tokens.filters.amount")}
          </Label>
          <Input
            // Keyed by the applied value, so clearing the filter elsewhere empties the box.
            key={filters.amountUsd ?? "none"}
            id={amountId}
            inputMode="decimal"
            placeholder={t("tokens.filters.amountPlaceholder")}
            defaultValue={filters.amountUsd ?? ""}
            aria-describedby={statusNote}
            onBlur={(e) => commitAmount(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && commitAmount(e.currentTarget.value)}
          />
        </div>
        <FilterChoices
          title={t("tokens.filters.tradingStatus")}
          value={filters.tradingStatus ?? ANY}
          onChange={(v) => onChange({ tradingStatus: v === ANY ? undefined : (v as TradingStatus) })}
          describedBy={statusNote}
        >
          <FilterChoice value={ANY}>{t("tokens.filters.any")}</FilterChoice>
          {TRADING_STATUSES.map((status) => (
            <FilterChoice key={status} value={status}>
              {t(`tokens.availability.state.${status}`)}
            </FilterChoice>
          ))}
        </FilterChoices>
      </FilterSection>
    </FilterPanel>
  );
}

/** The filter part of a query string, in a stable order: two strings that differ only in page, sort or the open token are the same filters. */
function filterSignature(search: string): string {
  const skip = new Set(["page", "size", "sort", "dir", "token"]);
  return [...new URLSearchParams(search)]
    .filter(([k]) => !skip.has(k))
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("&");
}

interface TokenChip extends FilterChip {
  remove: Partial<TokenFilters>;
}

/** One chip per condition in use, worded so it reads on its own: "Chain · Solana", "Liquidity ≥ $100K". */
export function activeChips(f: TokenFilters, t: Translate): TokenChip[] {
  const chips: TokenChip[] = [];
  const named = (key: string, name: MessageKey, value: string, remove: Partial<TokenFilters>) => chips.push({ key, name: t(name), value, remove });
  const plain = (key: string, value: string, remove: Partial<TokenFilters>) => chips.push({ key, value, remove });
  if (f.assetClass !== "all")
    named("class", "tokens.filters.assetClass", t(f.assetClass === "stock" ? "tokens.filters.stocks" : "tokens.filters.crypto"), { assetClass: "all" });
  if (f.chain) named("chain", "tokens.filters.chain", shortChain(f.chain), { chain: undefined });
  if (f.issuer) named("issuer", "tokens.filters.issuer", PROVIDER_NAME[f.issuer], { issuer: undefined });
  if (f.favorite) plain("favorite", t("tokens.filters.favorites"), { favorite: false });
  if (f.trusted) plain("top", t("tokens.filters.topChip", { n: TRUSTED_RANK_MAX }), { trusted: false });
  if (f.verified) plain("verified", t("tokens.filters.verified"), { verified: false });
  if (f.minLiquidityUsd)
    plain("liq", t("tokens.filters.liquidityAtLeast", { amount: thresholdText(f.minLiquidityUsd, LIQUIDITY_STEPS) }), { minLiquidityUsd: undefined });
  if (f.minVolume24hUsd)
    plain("vol", t("tokens.filters.volumeAtLeast", { amount: thresholdText(f.minVolume24hUsd, VOLUME_STEPS) }), { minVolume24hUsd: undefined });
  if (f.maxRisk) {
    const risk = RISK_OPTIONS.find((o) => o.value === f.maxRisk);
    if (risk) named("risk", "tokens.filters.maxRisk", t(risk.label), { maxRisk: undefined });
  }
  if (f.tag) named("tag", "tokens.filters.tag", f.tag, { tag: undefined });
  if (f.availableToBuy) plain("buy", t("tokens.filters.availableToBuy"), { availableToBuy: false });
  if (f.availableToSell) plain("sell", t("tokens.filters.availableToSell"), { availableToSell: false });
  if (f.amountUsd) plain("amount", t("tokens.filters.amountChip", { amount: formatUsd(f.amountUsd) }), { amountUsd: undefined });
  if (f.tradingStatus) named("status", "tokens.filters.tradingStatus", t(`tokens.availability.state.${f.tradingStatus}`), { tradingStatus: undefined });
  return chips;
}

interface TokenFilterBarProps {
  filters: TokenFilters;
  tags: string[];
  /** Everything in use, the search text included. */
  activeCount: number;
  /** Conditions in the panel, for the badge on its button. */
  panelCount: number;
  /** Tokens matching the current filters. */
  total: number | undefined;
  counting: boolean;
  onChange: (change: FilterChange) => void;
  onRestore: (search: string) => void;
  onClear: () => void;
  /** The result count: it ends the filter row, as the consequence of the filters. */
  summary?: ReactNode;
}

export function TokenFilterBar({ filters, tags, activeCount, panelCount, total, counting, onChange, onRestore, onClear, summary }: TokenFilterBarProps) {
  const t = useT();
  const [search, setSearch] = useState(filters.q);
  const debounced = useDebounced(search, 250);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const chips = activeChips(filters, t);

  useEffect(() => {
    if (debounced !== filters.q) onChange({ q: debounced });
    // Only the debounced text should push to the URL, so filters is deliberately not a dependency.
  }, [debounced]);

  useEffect(() => {
    // Keep the box in sync when filters are cleared or restored from the URL.
    setSearch(filters.q);
  }, [filters.q]);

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
            title={t("tokens.filters.searchHelp")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
        <FiltersPanel
          filters={filters}
          tags={tags}
          count={panelCount}
          total={total}
          counting={counting}
          onChange={onChange}
          onRestore={onRestore}
          triggerRef={triggerRef}
        />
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
        {summary && <div className="ml-auto shrink-0 text-right max-sm:w-full">{summary}</div>}
      </div>

      <FilterChips
        chips={chips}
        onRemove={(chip) => onChange(chip.remove)}
        onClearAll={activeCount > 0 ? onClear : undefined}
        clearLabel={t.plural("tokens.filters.clear", activeCount)}
        fallbackFocus={triggerRef}
      />
    </div>
  );
}
