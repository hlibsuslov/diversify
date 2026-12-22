import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowDownUpIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDollarSignIcon,
  DownloadIcon,
  FlameIcon,
  HistoryIcon,
  LayersIcon,
  LineChartIcon,
  SearchIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  StarIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { CHAINS, NATIVE, orderTokens, TRUSTED_RANK_MAX, type ChainKey, type PlacementOption, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDebounced } from "@/hooks/use-debounced";
import { useImportToken, useInfiniteTokens, useToken, useTokensOnChains } from "@/hooks/use-tokens";
import { MAINNET_KEYS } from "@/lib/chains";
import { formatCompactUsd, formatPct, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName, stockPremiumPct } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { useLiquidityLookup, type LiquidityView, type LookupState } from "@/hooks/use-liquidity";
import { ChainIcon, ChainLabel } from "./chain-icon";
import { LiquidityLabel } from "./liquidity-chip";
import { PickerPlaces } from "./picker-places";
import { contractNotes, useNoteLabel } from "./status-badges";
import { TokenIcon } from "./token-icon";
import {
  assetKey,
  buildEntries,
  coinMatch,
  effectiveSort,
  matchesText,
  nativeMatch,
  optionsOf,
  pickerGroups,
  PICKER_SECTIONS,
  type PickerEntry,
  type PickerOption,
  type PickerSection,
  type PickerSort,
  readRecent,
  rememberRecent,
  sectionQuery,
  sectionUsesTrust,
  tokenRefKey,
  toggleSelection,
  type PickerTokenRef,
  tokenIssuer,
} from "./token-picker-model";

/** One token, picked and done; or several, collected and added in one go (a basket). */
export type AssetPickerSelection =
  | { mode: "single"; value: string | null; onPick: (asset: string) => void; onPickRef?: (token: PickerTokenRef) => void }
  | {
      mode: "multi";
      /** Tokens already held: marked, and never picked twice. */
      taken: readonly PickerTokenRef[];
      /** How many tokens can still be added. */
      room: number;
      /** The most that can be held, for the message when full. */
      max: number;
      onAdd: (assets: PickerTokenRef[]) => void;
    };

export interface AssetPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chain: ChainKey;
  title: string;
  selection: AssetPickerSelection;
  /** Keep the list to crypto or to tokenized stocks. */
  assetClass?: Token["assetClass"];
  /**
   * How the chain's coin is offered: "native" picks the coin itself (send, a deposit); "wrapped" picks its wrapped
   * token when the search spells the coin (a basket holds BNB as WBNB). Not offered by default.
   */
  coin?: "native" | "wrapped";
}

const PAGE_SIZE = 50;
const PICKER_COLUMNS = "grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)_1rem] sm:grid-cols-[minmax(0,1.45fr)_minmax(0,0.8fr)_minmax(0,1fr)_1rem]";
const PICKER_MULTI_COLUMNS = "grid-cols-[1rem_minmax(0,1fr)_minmax(0,0.7fr)] sm:grid-cols-[1rem_minmax(0,1.45fr)_minmax(0,0.8fr)_minmax(0,1fr)]";
const SECTION_ICON: Record<PickerSection, LucideIcon> = {
  all: LayersIcon,
  popular: FlameIcon,
  stocks: LineChartIcon,
  stablecoins: CircleDollarSignIcon,
  favorites: StarIcon,
  recent: HistoryIcon,
};
const SORT_LABEL = { rank: "pickers.dialog.sortRank", liquidity: "pickers.dialog.sortLiquidity", symbol: "pickers.dialog.sortName" } as const;
const looksLikeAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** "Top 1000 only" is a safety choice, so a picker opened later starts the way the last one was left. */
let trustedPreference = true;

/** The sections a list can show once it is kept to one asset class. */
function sectionsFor(assetClass: Token["assetClass"] | undefined): readonly PickerSection[] {
  if (assetClass === "crypto") return PICKER_SECTIONS.filter((s) => s !== "stocks");
  if (assetClass === "stock") return PICKER_SECTIONS.filter((s) => s !== "popular" && s !== "stablecoins");
  return PICKER_SECTIONS;
}

/**
 * One place to choose tokens: a table on desktop, a sheet on a phone. The basket can browse across mainnets; callers
 * tied to an existing wallet still choose only its network. The same search, quick sections, liquidity grades and
 * keyboard actions work for both single and multiple selection.
 */
export function AssetPicker(props: AssetPickerProps) {
  const t = useT();
  const searchRef = useRef<HTMLInputElement>(null);
  const multi = props.selection.mode === "multi";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className={cn(
          "flex h-[min(48rem,90dvh)] flex-col gap-0 p-0 sm:max-w-4xl",
          // A phone gets a sheet from the bottom, as wide as the screen.
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:h-[92dvh] max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none",
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <DialogHeader className="flex-row items-center gap-2 px-5 pt-5 pb-1 pr-14 sm:px-6 sm:pr-14">
          <DialogTitle className="text-xl font-semibold">{props.title}</DialogTitle>
          {(CHAINS[props.chain].testnet || (props.selection.mode === "single" && !props.selection.onPickRef)) && (
            <ChainLabel chain={props.chain} size={14} className="text-xs text-muted-foreground" />
          )}
          <DialogDescription className="sr-only">{multi ? t("pickers.dialog.description") : t("pickers.dialog.descriptionOne")}</DialogDescription>
        </DialogHeader>
        {props.open && <Picker {...props} searchRef={searchRef} />}
      </DialogContent>
    </Dialog>
  );
}

function Picker({
  chain: initialChain,
  selection,
  assetClass,
  coin,
  onOpenChange,
  searchRef,
}: AssetPickerProps & { searchRef: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const id = useId();
  const multi = selection.mode === "multi";
  const acrossNetworks = !CHAINS[initialChain].testnet && (multi || Boolean(selection.onPickRef));
  const [network, setNetwork] = useState<ChainKey | "all">(initialChain);
  const chain = network === "all" ? initialChain : network;
  const all = network === "all";
  const ranked = !CHAINS[chain].testnet;
  const sections = sectionsFor(assetClass);
  const [search, setSearch] = useState("");
  const [section, setSection] = useState<PickerSection>("all");
  const [sort, setSort] = useState<PickerSort>(ranked && assetClass !== "stock" ? "rank" : "liquidity");
  const [trusted, setTrusted] = useState(trustedPreference);
  const [selected, setSelected] = useState<(PickerTokenRef & { symbol: string })[]>([]);
  const [active, setActive] = useState(0);
  /** The person searched, moved or picked: only then is the row they are on worth asking about. */
  const [touched, setTouched] = useState(false);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const recent = useMemo(
    () => (section === "recent" ? (all ? MAINNET_KEYS : [chain]).flatMap((key) => safeRecent(key).map((address) => ({ chain: key, address }))) : []),
    [all, chain, section],
  );
  const q = useDebounced(search.trim(), 250);

  const taken = selection.mode === "multi" ? selection.taken : [];
  const heldKeys = useMemo(() => taken.map(tokenRefKey), [taken]);
  const baseQuery = sectionQuery(section, { chain, q, sort, trusted, ranked, limit: PAGE_SIZE, held: heldKeys });
  // Every network: the server keeps testnets out, so a page and its count hold only what is shown.
  const query = baseQuery ? { ...baseQuery, ...(all && { chain: undefined, mainnet: true }), ...(assetClass && { assetClass }) } : null;
  const main = useInfiniteTokens(query ?? {}, { enabled: query !== null });
  const mainItems = useMemo(() => (main.data?.pages ?? []).flatMap((p) => p.items).filter((token) => all || token.chain === chain), [all, chain, main.data]);
  const hiddenCount = section === "popular" ? 0 : (main.data?.pages[0]?.hidden ?? 0);
  // What "Top N only" hides, listed after the rest once every trusted match is loaded.
  const hidden = useInfiniteTokens(
    { ...query, trusted: undefined, untrusted: true },
    { enabled: query !== null && hiddenCount > 0 && !main.hasNextPage && !main.isPlaceholderData },
  );
  const hiddenItems = useMemo(
    () => (hiddenCount > 0 ? (hidden.data?.pages ?? []).flatMap((p) => p.items).filter((token) => all || token.chain === chain) : []),
    [all, chain, hidden.data, hiddenCount],
  );
  const recentTokens = useTokensOnChains(recent);

  const native = useMemo(() => {
    if (all || assetClass === "stock" || (section !== "all" && section !== "popular")) return null;
    return coin === "native" ? coinMatch(chain, q) : coin === "wrapped" ? nativeMatch(chain, q) : null;
  }, [all, assetClass, section, coin, chain, q]);
  const nativeToken = useToken(chain, native && native.address !== NATIVE ? native.address : undefined);
  const takenKeys = useMemo(() => new Set(heldKeys), [heldKeys]);
  const room = selection.mode === "multi" ? selection.room : 1;

  const built = useMemo(() => {
    if (section === "recent")
      return buildEntries(
        // Newest first; a search ranks them as the catalog would.
        q
          ? orderTokens(
              recentTokens.filter((tk) => matchesText(tk, q)),
              { q, held: heldKeys },
            )
          : recentTokens,
        { acrossChains: all },
      );
    return buildEntries(mainItems, { native, acrossChains: all }).map((e) => (e.kind === "native" && !e.token ? { ...e, token: nativeToken.data ?? null } : e));
  }, [all, section, recentTokens, q, heldKeys, mainItems, native, nativeToken.data]);
  // Everything at once is grouped by kind, what the owner picks first; a quick section is one kind or the owner's own list.
  const groups = useMemo(() => pickerGroups(built, { section, q }), [section, q, built]);
  const entries = useMemo(() => groups.flatMap((g) => g.entries), [groups]);
  const hiddenEntries = useMemo(
    () =>
      buildEntries(hiddenItems, {
        acrossChains: all,
        exclude: new Set([...mainItems.map((tk) => (all ? tokenRefKey(tk) : assetKey(chain, tk.address))), ...(native ? [native.address] : [])]),
      }),
    [all, hiddenItems, mainItems, native, chain],
  );
  const options = useMemo(() => [...optionsOf(entries, true), ...optionsOf(hiddenEntries, true)], [entries, hiddenEntries]);
  // The last measurement of each listed catalog token (the server refuses a request naming one it doesn't have); looking queues nothing.
  const liquidity = useLiquidityLookup([
    ...(section === "recent" ? recentTokens : mainItems),
    ...hiddenItems,
    // The coin's wrapped token, when the catalog page didn't carry it.
    ...(native && nativeToken.data ? [nativeToken.data] : []),
  ]);
  const optionId = (i: number) => `${id}-option-${i}`;
  const refOf = (o: PickerOption): PickerTokenRef => ({ chain: o.chain ?? chain, address: o.address });
  const indexOf = new Map(options.map((o, i) => [tokenRefKey(refOf(o)), i]));
  const activeIndex = Math.min(active, options.length - 1);
  const current = options[activeIndex];
  const activeId = current ? optionId(activeIndex) : undefined;

  // A new search, section or sort starts from the top of its results.
  useEffect(() => {
    setActive(0);
    listEl?.scrollTo({ top: 0 });
  }, [q, section, sort, trusted, network, listEl]);
  // Keep the row the keyboard is on in view; the list loads more when its end shows.
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const selectedKeys = new Set(selected.map(tokenRefKey));
  const full = selected.length >= room;
  const importToken = useImportToken();
  const canImport =
    !all && looksLikeAddress(q) && !options.some((o) => assetKey(chain, o.address) === assetKey(chain, q)) && !main.isFetching && section !== "recent";

  function remember(tokens: readonly PickerTokenRef[]) {
    try {
      for (const on of new Set(tokens.map((token) => token.chain))) {
        rememberRecent(
          localStorage,
          on,
          tokens.filter((token) => token.chain === on).map((token) => token.address),
        );
      }
    } catch {
      // Storage blocked: Recent is a convenience.
    }
  }

  function choose(token: PickerTokenRef, symbol: string) {
    if (selection.mode === "single") {
      if (token.address !== NATIVE) remember([token]);
      if (selection.onPickRef) selection.onPickRef(token);
      else selection.onPick(token.address);
      onOpenChange(false);
      return;
    }
    setSelected((current) => toggleSelection(current, { ...token, symbol }, { taken: takenKeys, room }));
  }

  function add() {
    if (selection.mode !== "multi" || selected.length === 0) return;
    remember(selected);
    selection.onAdd(selected.map(({ chain, address }) => ({ chain, address })));
    onOpenChange(false);
  }

  function changeTrusted(next: boolean) {
    trustedPreference = next;
    setTrusted(next);
  }

  async function importAndPick() {
    try {
      const token = await importToken.mutateAsync({ chain, address: q });
      choose(token, token.symbol);
    } catch {
      // The error is shown under the list.
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const last = options.length - 1;
    const move = (to: number) => {
      e.preventDefault();
      setTouched(true);
      setActive(Math.max(0, Math.min(last, to)));
    };
    if (e.key === "ArrowDown") move(activeIndex + 1);
    else if (e.key === "ArrowUp") move(activeIndex - 1);
    else if (e.key === "PageDown") move(activeIndex + 10);
    else if (e.key === "PageUp") move(activeIndex - 10);
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && multi) {
      e.preventDefault();
      add();
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      if (!takenKeys.has(tokenRefKey(refOf(current)))) choose(refOf(current), current.symbol);
    }
  }

  const rowProps = (option: PickerOption): RowState => {
    const ref = refOf(option);
    const key = tokenRefKey(ref);
    const index = indexOf.get(key) ?? 0;
    const isTaken = takenKeys.has(key);
    const picked =
      selection.mode === "single" ? selection.value !== null && tokenRefKey({ chain: initialChain, address: selection.value }) === key : selectedKeys.has(key);
    return {
      id: optionId(index),
      active: index === activeIndex,
      multi,
      picked,
      taken: isTaken,
      disabled: isTaken || (multi && !picked && full),
      onPick: () => {
        setTouched(true);
        setActive(index);
        choose(ref, option.symbol);
      },
    };
  };

  const loading = query !== null && main.isFetching && mainItems.length === 0;
  const empty = !loading && !main.isError && options.length === 0 && hiddenCount === 0;
  const emptyText =
    section === "favorites" ? t("pickers.dialog.noFavorites") : section === "recent" ? t("pickers.dialog.noRecent") : t("pickers.noTokensMatch");
  const showTrust = ranked && sectionUsesTrust(section) && section !== "popular";
  const sortNow = effectiveSort(sort, section, ranked);

  return (
    <>
      <div className="flex shrink-0 flex-col gap-3 border-b px-4 pt-3 sm:px-6">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-autocomplete="list"
              aria-activedescendant={activeId}
              aria-label={t("pickers.dialog.search")}
              aria-describedby={`${id}-keys`}
              placeholder={t("pickers.dialog.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onKeyDown}
              autoComplete="off"
              spellCheck={false}
              // A quiet focus: the field has the focus from the start, so a glow would only add noise.
              className="h-10 w-full rounded-lg border border-input bg-muted/40 pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-foreground/30 focus-visible:bg-transparent"
            />
            {search && (
              <button
                type="button"
                aria-label={t("pickers.dialog.clearSearch")}
                onClick={() => {
                  setSearch("");
                  searchRef.current?.focus();
                }}
                className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <XIcon className="size-3.5" />
              </button>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 shrink-0 gap-1.5 px-2.5 text-muted-foreground"
                disabled={section === "recent"}
                aria-label={`${t("pickers.dialog.sortBy")}: ${t(SORT_LABEL[sortNow])}`}
              >
                <ArrowDownUpIcon />
                <span className="max-sm:sr-only">{t(SORT_LABEL[sortNow])}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t("pickers.dialog.sortBy")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sortNow} onValueChange={(v) => setSort(v as PickerSort)}>
                <DropdownMenuRadioItem value="rank" disabled={!ranked || section === "stocks" || assetClass === "stock"}>
                  {t("pickers.dialog.sortRank")}
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="liquidity">{t("pickers.dialog.sortLiquidity")}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="symbol">{t("pickers.dialog.sortName")}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <p id={`${id}-keys`} className="sr-only">
          {multi ? t("pickers.dialog.keys") : t("pickers.dialog.keysOne")}
        </p>
        {acrossNetworks && (
          <div className="flex min-w-0 items-center gap-3 text-sm">
            <span className="shrink-0 text-muted-foreground max-sm:sr-only">{t("pickers.dialog.colNetwork")}</span>
            <div className="min-w-0 overflow-x-auto [scrollbar-width:none] max-sm:w-full">
              <ToggleGroup
                type="single"
                size="sm"
                spacing={1}
                value={network}
                onValueChange={(value) => value && setNetwork(value as ChainKey | "all")}
                aria-label={t("pickers.dialog.colNetwork")}
                className="max-sm:w-full max-sm:justify-between max-sm:gap-0"
              >
                <ToggleGroupItem
                  value="all"
                  className="gap-2 bg-transparent px-2 font-normal text-muted-foreground max-sm:gap-1 max-sm:px-1 max-sm:text-xs data-[state=on]:bg-transparent data-[state=on]:text-primary"
                >
                  {t("baskets.page.allChains")}
                </ToggleGroupItem>
                {MAINNET_KEYS.map((key) => (
                  <ToggleGroupItem
                    key={key}
                    value={key}
                    className="gap-2 bg-transparent px-2 font-normal text-muted-foreground max-sm:gap-1 max-sm:px-1 max-sm:text-xs data-[state=on]:bg-transparent data-[state=on]:font-medium data-[state=on]:text-primary"
                  >
                    <ChainLabel chain={key} short size={14} className="max-sm:gap-1" />
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          </div>
        )}
        <div className="flex items-center gap-3">
          <div className="-mx-1 min-w-0 flex-1 overflow-x-auto px-1 [scrollbar-width:none]">
            <ToggleGroup
              type="single"
              size="sm"
              spacing={0}
              value={section}
              onValueChange={(v) => v && setSection(v as PickerSection)}
              aria-label={t("pickers.dialog.sections")}
            >
              {sections.map((s) => {
                const Icon = SECTION_ICON[s];
                return (
                  <ToggleGroupItem
                    key={s}
                    value={s}
                    className="h-9 !rounded-none border-b-2 border-transparent bg-transparent px-2 text-sm font-normal text-muted-foreground hover:bg-transparent data-[state=on]:border-primary data-[state=on]:bg-transparent data-[state=on]:font-medium data-[state=on]:text-foreground"
                  >
                    <Icon data-icon="inline-start" aria-hidden="true" />
                    {t(`pickers.dialog.${s}`)}
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
          </div>
          {showTrust && (
            <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}>
              <ShieldCheckIcon className={cn("size-3.5", trusted && "text-success")} aria-hidden="true" />
              <label htmlFor={`${id}-top`} className="cursor-pointer max-sm:sr-only">
                {t("pickers.topOnly", { n: TRUSTED_RANK_MAX })}
              </label>
              <Switch
                id={`${id}-top`}
                size="sm"
                checked={trusted}
                onCheckedChange={changeTrusted}
                aria-label={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}
              />
            </div>
          )}
        </div>
      </div>

      <div ref={setListEl} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div
          aria-hidden="true"
          className={cn(
            "sticky top-0 z-10 grid items-center gap-3 border-b bg-popover px-4 py-2 text-xs text-muted-foreground sm:px-6",
            multi ? PICKER_MULTI_COLUMNS : PICKER_COLUMNS,
          )}
        >
          {multi && <span />}
          <span>{t("pickers.dialog.colToken")}</span>
          <span className="max-sm:hidden">{t("pickers.dialog.colNetwork")}</span>
          <span>{t("pickers.dialog.colLiquidity")}</span>
          {!multi && <span />}
        </div>
        {loading && (
          <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground" role="status">
            <Spinner /> {t("common.searching")}
          </div>
        )}
        {main.isError && mainItems.length === 0 && <p className="px-4 py-3 text-sm text-danger">{t("pickers.tokensLoadError")}</p>}
        {empty && !canImport && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{emptyText}</p>}
        <div id={`${id}-list`} role="listbox" aria-multiselectable={multi} aria-label={t("pickers.dialog.list")} className="flex flex-col pb-1">
          {groups.map((g) =>
            g.kind ? (
              <div key={g.kind} role="group" aria-labelledby={`${id}-kind-${g.kind}`} className="flex flex-col border-t first:border-t-0">
                <div id={`${id}-kind-${g.kind}`} className="px-4 pt-3 pb-1.5 text-sm font-medium text-muted-foreground sm:px-6">
                  {t(`pickers.dialog.kinds.${g.kind}`)}
                </div>
                <Entries entries={g.entries} chain={chain} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />
              </div>
            ) : (
              <Entries key={g.kind ?? "list"} entries={g.entries} chain={chain} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />
            ),
          )}
          <LoadMore root={listEl} list={main} />
          {hiddenCount > 0 && !main.hasNextPage && (
            <div role="group" aria-labelledby={`${id}-hidden`} className="mt-1 flex flex-col border-t pt-1">
              <div id={`${id}-hidden`} className="flex items-center gap-1.5 px-4 pt-2 pb-1 text-xs text-warning" title={t("pickers.dialog.hiddenNote")}>
                <ShieldAlertIcon className="size-3.5" aria-hidden="true" />
                <span className="font-medium">
                  {all ? t("pickers.dialog.outsideTop", { n: TRUSTED_RANK_MAX }) : t.plural("pickers.dialog.hidden", hiddenCount, { n: TRUSTED_RANK_MAX })}
                </span>
              </div>
              <Entries entries={hiddenEntries} chain={chain} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />
              {hidden.isFetching && hiddenItems.length === 0 && (
                <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground" role="status">
                  <Spinner /> {t("common.searching")}
                </div>
              )}
              <LoadMore root={listEl} list={hidden} />
            </div>
          )}
        </div>
        {canImport && (
          <div className="flex flex-col gap-1.5 border-t px-4 py-3">
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => void importAndPick()} disabled={importToken.isPending}>
              {importToken.isPending ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
              {t("pickers.import")} <span className="font-mono text-xs">{shortMiddle(q, 6, 4)}</span>
            </Button>
            {ranked && <p className="text-xs text-warning">{t("pickers.notTopImportWarning", { n: TRUSTED_RANK_MAX })}</p>}
            {importToken.isError && <p className="text-xs text-danger">{importToken.error.message}</p>}
          </div>
        )}
      </div>

      {(touched || q !== "") && current && current.address !== NATIVE && ranked && (
        <PickerPlaces
          token={refOf(current)}
          symbol={current.symbol}
          {...(acrossNetworks && {
            onPick: (o: PlacementOption) => choose({ chain: o.chain, address: o.address }, o.symbol),
            picked: (o: PlacementOption) => takenKeys.has(tokenRefKey(o)) || selectedKeys.has(tokenRefKey(o)),
          })}
        />
      )}

      {selection.mode === "multi" && (
        <>
          {selected.length > 0 && (
            <ul aria-label={t("pickers.dialog.picked")} className="flex shrink-0 gap-1.5 overflow-x-auto border-t px-3 py-2 [scrollbar-width:thin]">
              {selected.map((token) => {
                const { chain, address, symbol } = token;
                const key = tokenRefKey(token);
                return (
                  <li key={key} className="shrink-0">
                    <span className="flex h-7 items-center gap-1.5 rounded-full border pr-1 pl-1.5 text-xs font-medium">
                      <TokenIcon chain={chain} asset={address} symbol={symbol} size="xs" />
                      {symbol}
                      {acrossNetworks && <ChainIcon chain={chain} size={12} />}
                      <button
                        type="button"
                        aria-label={t("pickers.dialog.unpick", { symbol })}
                        onClick={() => setSelected((s) => s.filter((a) => tokenRefKey(a) !== key))}
                        className="flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <XIcon className="size-3" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <DialogFooter className="mx-0 mb-0 flex-row flex-wrap items-center justify-end gap-2 rounded-b-xl bg-popover px-4 py-2.5 max-sm:rounded-none sm:px-6">
            <p className="mr-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
              {selection.room === 0
                ? t("pickers.dialog.full", { max: selection.max })
                : selected.length > 0
                  ? `${t.plural("pickers.dialog.selected", selected.length)} · ${t.plural("pickers.dialog.room", selection.room - selected.length)}`
                  : t.plural("pickers.dialog.room", selection.room)}
            </p>
            {selected.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setSelected([])}>
                {t("pickers.dialog.clear")}
              </Button>
            )}
            <Button type="button" size="sm" onClick={add} disabled={selected.length === 0}>
              {selected.length > 0 ? t.plural("pickers.dialog.add", selected.length) : t("pickers.dialog.addNone")}
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  );
}

function safeRecent(chain: ChainKey): string[] {
  try {
    return readRecent(localStorage, chain);
  } catch {
    return [];
  }
}

interface RowState {
  id: string;
  active: boolean;
  multi: boolean;
  picked: boolean;
  taken: boolean;
  disabled: boolean;
  onPick: () => void;
}

type Lookup = ReturnType<typeof useLiquidityLookup>;

function Entries({
  entries,
  chain,
  ranked,
  rowProps,
  liquidity,
}: {
  entries: readonly PickerEntry[];
  chain: ChainKey;
  ranked: boolean;
  rowProps: (o: PickerOption) => RowState;
  liquidity: Lookup;
}) {
  const t = useT();
  const id = useId();
  return entries.map((e) => {
    if (e.kind === "native") {
      const own = e.native.address === NATIVE;
      return (
        <Row
          key={e.key}
          {...rowProps({ key: e.key, address: e.native.address, symbol: e.native.coin, chain })}
          chain={chain}
          symbol={e.native.coin}
          secondary={own ? t("pickers.nativeCoin") : t("pickers.dialog.heldAs", { wrapped: e.native.symbol, coin: e.native.coin })}
          token={own ? null : e.token}
          ranked={ranked}
          liquidity={own || !e.token ? undefined : liquidity(chain, e.token.address)}
          icon={<TokenIcon chain={chain} asset={NATIVE} symbol={e.native.coin} size="lg" />}
        />
      );
    }
    if (e.kind === "token") return <TokenRow key={e.key} token={e.token} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />;
    const head = `${id}-${e.key}`;
    return (
      <div key={e.key} role="group" aria-labelledby={head} className="flex flex-col">
        <div id={head} className="px-4 pt-2 pb-0.5 text-xs font-medium text-muted-foreground sm:px-6">
          {e.company ? t("pickers.dialog.stockGroup", { name: e.company, ticker: e.ticker }) : e.ticker} &middot;{" "}
          {t.plural("pickers.dialog.issuers", e.tokens.length)}
        </div>
        {e.tokens.map((token) => (
          <TokenRow key={tokenRefKey(token)} token={token} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />
        ))}
      </div>
    );
  });
}

function TokenRow({ token, ranked, rowProps, liquidity }: { token: Token; ranked: boolean; rowProps: (o: PickerOption) => RowState; liquidity: Lookup }) {
  const issuer = issuerName(tokenIssuer(token));
  return (
    <Row
      {...rowProps({ key: token.address, address: token.address, symbol: token.symbol, chain: token.chain })}
      chain={token.chain}
      symbol={token.symbol}
      secondary={token.name}
      issuer={issuer}
      token={token}
      ranked={ranked}
      liquidity={liquidity(token.chain, token.address)}
      icon={<TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="lg" />}
    />
  );
}

/**
 * The warnings that change a decision, as quiet marks next to the symbol: a halted stock, a token outside the top N,
 * thin liquidity, and the contract notes (summed up in one mark, spelled out for screen readers and on hover).
 */
function RiskMarks({ token, ranked }: { token: Token; ranked: boolean }) {
  const t = useT();
  const noteLabel = useNoteLabel();
  const notes = contractNotes(token.risk).map(noteLabel);
  const stock = token.assetClass === "stock" ? token.stock : null;
  const unranked = ranked && token.assetClass === "crypto" && token.rank === null;
  const thin = isThinLiquidity(token);
  return (
    <>
      {stock?.halted && (
        <Badge variant="danger" className="h-4 px-1 text-[10px]">
          {t("status.halted")}
        </Badge>
      )}
      {stock?.unlistedSince && (
        <Badge variant="warning" className="h-4 px-1 text-[10px]">
          {t("status.unlisted")}
        </Badge>
      )}
      {unranked && (
        <Badge variant="warning" className="h-4 px-1 text-[10px]">
          {t("pickers.notTop", { n: TRUSTED_RANK_MAX })}
        </Badge>
      )}
      {(thin || notes.length > 0) && (
        <span
          className={cn("inline-flex", thin ? "text-warning" : "text-muted-foreground")}
          title={[thin && t("pickers.thinLiquidity"), notes.length > 0 && t("pickers.notes", { list: notes.join(", ") })].filter(Boolean).join(" · ")}
        >
          <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">
            {[thin && t("pickers.thinLiquidity"), notes.length > 0 && t("pickers.notes", { list: notes.join(", ") })].filter(Boolean).join(". ")}
          </span>
        </span>
      )}
    </>
  );
}

/** One row a person can pick: every token can be picked, risk is the owner's call, so warnings are shown, never enforced. */
function Row({
  id,
  active,
  multi,
  picked,
  taken,
  disabled,
  onPick,
  chain,
  symbol,
  secondary,
  issuer = null,
  icon,
  token,
  ranked,
  liquidity,
}: RowState & {
  chain: ChainKey;
  symbol: string;
  secondary: string;
  issuer?: string | null;
  icon: ReactNode;
  token: Token | null;
  ranked: boolean;
  liquidity?: { profile: LiquidityView | undefined; state: LookupState } | undefined;
}) {
  const t = useT();
  const premium = token?.assetClass === "stock" ? stockPremiumPct(token) : null;
  const pools = token?.market?.liquidityUsd ?? null;
  return (
    <div
      id={id}
      role="option"
      aria-selected={picked}
      aria-disabled={disabled || undefined}
      data-active={active || undefined}
      onClick={() => !disabled && onPick()}
      className={cn(
        "grid min-h-14 shrink-0 cursor-pointer items-center gap-3 border-b border-border/70 px-4 py-2 text-sm select-none hover:bg-muted/50 data-active:bg-muted sm:px-6",
        multi ? PICKER_MULTI_COLUMNS : PICKER_COLUMNS,
        disabled && !picked && "cursor-default opacity-55",
      )}
    >
      {multi && (
        <span
          aria-hidden="true"
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
            (picked || taken) && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {(picked || taken) && <CheckIcon className="size-3" />}
        </span>
      )}
      <span className="flex min-w-0 items-center gap-3">
        <span className="shrink-0">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-semibold">{symbol}</span>
            {token && <RiskMarks token={token} ranked={!CHAINS[chain].testnet && ranked} />}
          </span>
          <span className="flex min-w-0 gap-1 text-xs text-muted-foreground">
            {issuer && <span className="shrink-0 font-medium text-foreground/80">{issuer} ·</span>}
            <span className="truncate">{secondary}</span>
          </span>
          <ChainLabel chain={chain} short size={12} className="text-xs text-muted-foreground sm:hidden" />
        </span>
      </span>
      <ChainLabel chain={chain} short className="min-w-0 text-sm text-muted-foreground max-sm:hidden" />
      <span className="flex min-w-0 flex-col items-start gap-0.5 text-xs text-muted-foreground tabular-nums">
        {taken ? (
          <span>{t("pickers.dialog.inBasket")}</span>
        ) : (
          <>
            {token && (
              <LiquidityLabel
                profile={liquidity?.profile}
                state={liquidity?.state ?? "loading"}
                className="max-w-full max-sm:flex-wrap max-sm:[&_span]:whitespace-normal max-sm:[&_span]:overflow-visible"
              />
            )}
            {(pools !== null || premium !== null) && (
              <span className="flex flex-wrap gap-x-2">
                {pools !== null && (
                  <span>
                    {t("liquidity.pools")} {formatCompactUsd(pools)}
                  </span>
                )}
                {premium !== null && (
                  <span title={t("pickers.dialog.premiumTitle")}>{t("pickers.dialog.premium", { value: formatPct(premium, { sign: true }) })}</span>
                )}
              </span>
            )}
          </>
        )}
      </span>
      {!multi &&
        (picked ? (
          <CheckIcon className="size-4 text-primary" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        ))}
    </div>
  );
}

interface Pages {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isPlaceholderData: boolean;
  fetchNextPage: () => Promise<unknown>;
}

/** Loads the next page when the end of a list scrolls into view, with a retry when that fails. */
function LoadMore({ root, list }: { root: HTMLElement | null; list: Pages }) {
  const t = useT();
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage } = list;
  useEffect(() => {
    if (!root || !sentinel || !hasNextPage || isFetchingNextPage || isFetchNextPageError || isPlaceholderData) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
      },
      { root, rootMargin: "0px 0px 200px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [root, sentinel, hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage]);
  if (!hasNextPage) return null;
  return (
    <div ref={setSentinel} role="presentation" className="flex min-h-px items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
      {isFetchingNextPage && (
        <>
          <Spinner /> {t("common.loadingMore")}
        </>
      )}
      {isFetchNextPageError && (
        <button
          type="button"
          className="rounded-sm px-1 underline underline-offset-2 hover:text-foreground focus-visible:bg-muted"
          onClick={() => void fetchNextPage()}
        >
          {t("pickers.loadMoreFailed")}
        </button>
      )}
    </div>
  );
}
