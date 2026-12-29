import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import {
  ArrowDownUpIcon,
  ChevronDownIcon,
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
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { CHAINS, NATIVE, orderTokens, TRUSTED_RANK_MAX, type ChainKey, type PlacementOption, type Token } from "@diversify/shared";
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
import { SegmentedControl, SegmentedControlItem } from "@/components/ui/segmented-control";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDebounced } from "@/hooks/use-debounced";
import { useImportToken, useInfiniteTokens, useToken, useTokensOnChains } from "@/hooks/use-tokens";
import { MAINNET_KEYS } from "@/lib/chains";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useLiquidityLookup } from "@/hooks/use-liquidity";
import { ChainIcon, ChainLabel } from "./chain-icon";
import { useLiquidityDetails } from "./liquidity-details";
import { LivelyMascot } from "./lively-mascot";
import { play } from "./mascot-stage";
import { PickerPlaces } from "./picker-places";
import { Entries, PickerHead, stepBadge, type RowState } from "./picker-rows";
import { AssetSymbol } from "./token-amount";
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
} from "./token-picker-model";

/** Pick one token, edit the accepted deposits on one chain, or collect additions to a basket. */
export type AssetPickerSelection =
  | { mode: "deposits"; addresses: readonly string[]; onApply: (addresses: string[]) => void }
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
  basket?: boolean;
  /** Keep the list to crypto or to tokenized stocks. */
  assetClass?: Token["assetClass"];
  /**
   * How the chain's coin is offered: "native" picks the coin itself (send, a deposit); "wrapped" picks its wrapped
   * token when the search spells the coin (a basket holds BNB as WBNB). Not offered by default.
   */
  coin?: "native" | "wrapped";
}

const PAGE_SIZE = 50;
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
  const deposits = props.selection.mode === "deposits";
  const multi = props.selection.mode !== "single";
  const compact = deposits || Boolean(props.basket);
  const fixed = deposits || CHAINS[props.chain].testnet || (props.selection.mode === "single" && !props.selection.onPickRef);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className={cn(
          "flex h-[min(48rem,90dvh)] flex-col gap-0 p-0 sm:max-w-4xl",
          compact && "h-[min(44rem,90dvh)] overflow-hidden rounded-2xl sm:max-w-2xl",
          props.basket && "sm:max-w-3xl",
          // A phone gets a sheet from the bottom, as wide as the screen.
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:h-[92dvh] max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none",
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          if (compact && !window.matchMedia("(pointer: fine)").matches) (e.currentTarget as HTMLElement)?.focus();
          else searchRef.current?.focus();
        }}
      >
        <DialogHeader className="gap-1.5 px-4 pt-5 sm:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pr-9">
            {!compact && <LivelyMascot leads="window" mood="look" className="-my-2.5 -ml-2 size-12" />}
            <DialogTitle className="text-xl font-semibold">{props.title}</DialogTitle>
            {fixed && <ChainLabel chain={props.chain} short size={18} className="gap-1.5 text-sm font-medium text-muted-foreground" />}
          </div>
          <DialogDescription className={deposits ? undefined : "sr-only"}>
            {t(deposits ? "strategies.trigger.pickerHelp" : multi ? "pickers.dialog.description" : "pickers.dialog.descriptionOne")}
          </DialogDescription>
        </DialogHeader>
        {props.open && <Picker {...props} basket={Boolean(props.basket)} compact={compact} searchRef={searchRef} />}
      </DialogContent>
    </Dialog>
  );
}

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

/** Deposit tokens are edited as a set, while a basket only accepts additions up to its remaining capacity. */
function usePickerSelection(selection: AssetPickerSelection, chain: ChainKey, takenKeys: Set<string>, onOpenChange: (open: boolean) => void) {
  const deposits = selection.mode === "deposits";
  const room = selection.mode === "multi" ? selection.room : Number.POSITIVE_INFINITY;
  const [selected, setSelected] = useState<(PickerTokenRef & { symbol: string })[]>(() =>
    deposits ? selection.addresses.map((address) => ({ chain, address, symbol: "" })) : [],
  );
  const selectedKeys = new Set(selected.map(tokenRefKey));
  const full = selected.length >= room;
  function choose(token: PickerTokenRef, symbol: string) {
    if (selection.mode === "single") {
      if (token.address !== NATIVE) remember([token]);
      if (selection.onPickRef) selection.onPickRef(token);
      else selection.onPick(token.address);
      onOpenChange(false);
      return;
    }
    if (!deposits && !selectedKeys.has(tokenRefKey(token)) && !full) play("nod");
    setSelected((current) => toggleSelection(current, { ...token, symbol }, { taken: takenKeys, room }));
  }

  function add() {
    if (selection.mode === "deposits") {
      const previous = new Set(selection.addresses.map((a) => assetKey(chain, a)));
      remember(selected.filter(({ address }) => !previous.has(assetKey(chain, address))));
      selection.onApply(selected.map(({ address }) => address));
      onOpenChange(false);
      return;
    }
    if (selection.mode !== "multi" || selected.length === 0) return;
    remember(selected);
    selection.onAdd(selected.map(({ chain, address }) => ({ chain, address })));
    onOpenChange(false);
  }

  return { selected, setSelected, selectedKeys, full, choose, add };
}

function usePickerFilters(initialChain: ChainKey, selection: AssetPickerSelection, assetClass: Token["assetClass"] | undefined) {
  const deposits = selection.mode === "deposits";
  const multi = selection.mode !== "single";
  const acrossNetworks = !CHAINS[initialChain].testnet && (selection.mode === "multi" || (selection.mode === "single" && Boolean(selection.onPickRef)));
  const [network, setNetwork] = useState<ChainKey | "all">(initialChain);
  const chain = network === "all" ? initialChain : network;
  const all = network === "all";
  const ranked = !CHAINS[chain].testnet;
  const sections = sectionsFor(assetClass);
  const [search, setSearch] = useState("");
  const [section, setSection] = useState<PickerSection>("all");
  const [sort, setSort] = useState<PickerSort>(ranked && assetClass !== "stock" ? "rank" : "liquidity");
  const [trusted, setTrusted] = useState(trustedPreference);

  function changeTrusted(next: boolean) {
    trustedPreference = next;
    setTrusted(next);
  }

  const showTrust = ranked && sectionUsesTrust(section) && section !== "popular";
  const sortNow = effectiveSort(sort, section, ranked);

  return {
    deposits,
    multi,
    acrossNetworks,
    network,
    setNetwork,
    chain,
    all,
    ranked,
    sections,
    search,
    setSearch,
    section,
    setSection,
    sort,
    sortNow,
    setSort,
    trusted,
    showTrust,
    changeTrusted,
    assetClass,
  };
}

function usePickerCatalog(filters: ReturnType<typeof usePickerFilters>, selection: AssetPickerSelection, coin: AssetPickerProps["coin"]) {
  const { deposits, chain, all, ranked, assetClass, search, section, sort, trusted } = filters;
  const recent = useMemo(
    () => (section === "recent" ? (all ? MAINNET_KEYS : [chain]).flatMap((key) => safeRecent(key).map((address) => ({ chain: key, address }))) : []),
    [all, chain, section],
  );
  const q = useDebounced(search.trim(), 250);

  const taken = selection.mode === "multi" ? selection.taken : undefined;
  const heldKeys = useMemo(() => taken?.map(tokenRefKey) ?? [], [taken]);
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
  const liquidity = useLiquidityLookup(
    deposits
      ? []
      : [
          ...(section === "recent" ? recentTokens : mainItems),
          ...hiddenItems,
          // The coin's wrapped token, when the catalog page didn't carry it.
          ...(native && nativeToken.data ? [nativeToken.data] : []),
        ],
  );
  const loading = query !== null && main.isFetching && mainItems.length === 0;
  const failed = main.isError && mainItems.length === 0;
  const loadingHidden = hidden.isFetching && hiddenItems.length === 0;
  const empty = !loading && !main.isError && options.length === 0 && hiddenCount === 0;
  return { q, main, hidden, hiddenCount, takenKeys, groups, hiddenEntries, options, liquidity, loading, failed, loadingHidden, empty };
}

function searchPending(compact: boolean, filters: ReturnType<typeof usePickerFilters>, q: string, placeholder: boolean) {
  return compact && (filters.search.trim() !== q || (filters.section !== "recent" && placeholder));
}

function canImportAddress(filters: ReturnType<typeof usePickerFilters>, q: string, options: readonly PickerOption[], searching: boolean, fetching: boolean) {
  const { all, chain, section } = filters;
  return (
    !searching && !all && looksLikeAddress(q) && !options.some((o) => assetKey(chain, o.address) === assetKey(chain, q)) && !fetching && section !== "recent"
  );
}

/** A row whose networks can be compared: a token of the ranked list, never one that only pays, once the person has shown interest. */
function placeable(filters: ReturnType<typeof usePickerFilters>, option: PickerOption | undefined, touched: boolean, q: string) {
  const attended = touched || q !== "";
  return attended && !filters.deposits && filters.ranked && option?.address !== NATIVE ? option : undefined;
}

function emptyMessage(section: PickerSection) {
  if (section === "favorites") return "pickers.dialog.noFavorites";
  if (section === "recent") return "pickers.dialog.noRecent";
  return "pickers.noTokensMatch";
}

function Picker({
  chain: initialChain,
  basket,
  compact,
  selection,
  assetClass,
  coin,
  onOpenChange,
  searchRef,
}: AssetPickerProps & { basket: boolean; compact: boolean; searchRef: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const id = useId();
  const filters = usePickerFilters(initialChain, selection, assetClass);
  const { deposits, multi, acrossNetworks, network, chain, all, ranked, section, sort, trusted } = filters;
  const [active, setActive] = useState(0);
  /** The person searched, moved or picked: only then is the row they are on worth asking about. */
  const [touched, setTouched] = useState(false);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const { q, main, hidden, hiddenCount, takenKeys, groups, hiddenEntries, options, liquidity, loading, failed, loadingHidden, empty } = usePickerCatalog(
    filters,
    selection,
    coin,
  );
  const details = useLiquidityDetails(liquidity, searchRef);
  const optionId = (i: number) => `${id}-option-${i}`;
  const refOf = (o: PickerOption): PickerTokenRef => ({ chain: o.chain ?? chain, address: o.address });
  const indexOf = new Map(options.map((o, i) => [tokenRefKey(refOf(o)), i]));
  const activeIndex = Math.min(active, options.length - 1);
  // Do not accept Enter on a previous result while the search catches up with the text.
  const searching = searchPending(compact, filters, q, main.isPlaceholderData);
  const current = searching ? undefined : options[activeIndex];
  const activeId = current ? optionId(activeIndex) : undefined;
  const asked = placeable(filters, current, touched, q);

  // A new search, section or sort starts from the top of its results.
  useEffect(() => {
    setActive(0);
    listEl?.scrollTo({ top: 0 });
  }, [q, section, sort, trusted, network, listEl]);
  // Keep the row the keyboard is on in view; the list loads more when its end shows.
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const { selected, setSelected, selectedKeys, full, choose, add } = usePickerSelection(selection, chain, takenKeys, onOpenChange);
  const importToken = useImportToken();
  const canImport = canImportAddress(filters, q, options, searching, main.isFetching);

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
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (current && !takenKeys.has(tokenRefKey(refOf(current)))) choose(refOf(current), current.symbol);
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

  const rows = { chain, ranked, deposits, basket, network: all, rowProps, liquidity, details: details.opener };
  const visibleGroups = searching ? [] : groups;

  return (
    <>
      <PickerToolbar compact={compact} id={id} searchRef={searchRef} activeId={activeId} onKeyDown={onKeyDown} filters={filters} />
      <div ref={setListEl} className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", basket && "[overflow-anchor:none]")}>
        {!compact && <PickerHead multi={multi} />}
        {(loading || searching) && (
          <div className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground" role="status">
            <Spinner /> {t("common.searching")}
          </div>
        )}
        {failed && <p className="px-4 py-3 text-sm text-danger">{t("pickers.tokensLoadError")}</p>}
        {!searching && empty && !canImport && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t(emptyMessage(section))}</p>}
        <div
          id={`${id}-list`}
          role="listbox"
          aria-multiselectable={multi}
          aria-label={t("pickers.dialog.list")}
          onKeyDown={(e) => stepBadge(e, (id) => setActive(options.findIndex((_, i) => optionId(i) === id)))}
          aria-busy={searching}
          className="flex flex-col pb-1 aria-busy:hidden"
        >
          {visibleGroups.map((g) =>
            g.kind ? (
              <div key={g.kind} role="group" aria-labelledby={`${id}-kind-${g.kind}`} className="flex flex-col border-t first:border-t-0">
                <div id={`${id}-kind-${g.kind}`} className="px-4 pt-3 pb-1.5 text-sm font-medium text-muted-foreground sm:px-6">
                  {t(`pickers.dialog.kinds.${g.kind}`)}
                </div>
                <Entries entries={g.entries} {...rows} />
              </div>
            ) : (
              <Entries key={g.kind ?? "list"} entries={g.entries} {...rows} />
            ),
          )}
          <LoadMore root={listEl} list={main} />
          {!searching && hiddenCount > 0 && !main.hasNextPage && (
            <div role="group" aria-labelledby={`${id}-hidden`} className="mt-1 flex flex-col border-t pt-1">
              <div id={`${id}-hidden`} className="flex items-center gap-1.5 px-4 pt-2 pb-1 text-xs text-warning" title={t("pickers.dialog.hiddenNote")}>
                <ShieldAlertIcon className="size-3.5" aria-hidden="true" />
                <span className="font-medium">
                  {all ? t("pickers.dialog.outsideTop", { n: TRUSTED_RANK_MAX }) : t.plural("pickers.dialog.hidden", hiddenCount, { n: TRUSTED_RANK_MAX })}
                </span>
              </div>
              <Entries entries={hiddenEntries} {...rows} />
              {loadingHidden && (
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

      {details.element}
      {asked && (
        <PickerPlaces
          token={refOf(asked)}
          symbol={asked.symbol}
          {...(acrossNetworks && {
            onPick: (o: PlacementOption) => choose({ chain: o.chain, address: o.address }, o.symbol),
            picked: (o: PlacementOption) => takenKeys.has(tokenRefKey(o)) || selectedKeys.has(tokenRefKey(o)),
          })}
        />
      )}

      {deposits && (
        <>
          <ul aria-label={t("pickers.dialog.picked")} className="flex shrink-0 gap-2 overflow-x-auto border-t px-4 py-2 empty:hidden sm:px-6">
            {selected.map(({ address }) => (
              <li key={address} className="shrink-0">
                <button
                  type="button"
                  title={address}
                  className="flex min-h-9 cursor-pointer items-center gap-2 rounded-full bg-foreground/7 px-3 text-sm font-medium hover:bg-foreground/12 focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setSelected((tokens) => tokens.filter((t) => t.address !== address))}
                >
                  <span className="sr-only">{t("strategies.trigger.removeToken")} </span>
                  <AssetSymbol chain={chain} asset={address} iconSize="sm" />
                  <XIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <DialogFooter className="mx-0 mb-0 flex-row items-center justify-between bg-popover px-4 py-3 sm:px-6">
            <span aria-live="polite" className="mr-auto shrink-0 text-sm text-muted-foreground tabular-nums">
              {t.plural("pickers.dialog.selected", selected.length)}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" className="max-sm:hidden" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="button" onClick={add}>
                {t("strategies.trigger.apply")}
              </Button>
            </div>
          </DialogFooter>
        </>
      )}
      {selection.mode === "multi" && (
        <>
          <PickedTokens tokens={selected} networks={acrossNetworks} onRemove={(key) => setSelected((s) => s.filter((a) => tokenRefKey(a) !== key))} />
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

function PickerToolbar({
  compact,
  id,
  activeId,
  searchRef,
  onKeyDown,
  filters,
}: {
  compact: boolean;
  id: string;
  activeId: string | undefined;
  searchRef: RefObject<HTMLInputElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  filters: ReturnType<typeof usePickerFilters>;
}) {
  const t = useT();
  const {
    search,
    setSearch,
    section,
    setSection,
    sortNow,
    setSort,
    ranked,
    assetClass,
    acrossNetworks,
    network,
    setNetwork,
    sections,
    showTrust,
    trusted,
    changeTrusted,
    multi,
    deposits,
  } = filters;
  const SectionIcon = SECTION_ICON[section];
  const category = (key: PickerSection) => t(key === "all" ? "pickers.dialog.allTypes" : `pickers.dialog.${key}`);
  return (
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
            aria-label={t(deposits ? "strategies.trigger.pickerSearch" : "pickers.dialog.search")}
            aria-describedby={`${id}-keys`}
            placeholder={t(compact ? "strategies.trigger.pickerSearch" : "pickers.dialog.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
            // A quiet focus: the field has the focus from the start, so a glow would only add noise.
            className="h-10 w-full rounded-lg border border-input bg-muted/40 pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:bg-transparent dark:bg-field dark:focus-visible:bg-field"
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
      <div className={compact ? "flex flex-wrap items-center gap-x-3 gap-y-2 pb-3" : "contents"}>
        {acrossNetworks && (
          <div className={cn("flex min-w-0 items-center gap-3 text-sm", compact && "max-sm:w-full")}>
            <span className={compact ? "sr-only" : "shrink-0 text-muted-foreground max-sm:sr-only"}>{t("pickers.dialog.colNetwork")}</span>
            <SegmentedControl
              size="sm"
              width="full"
              className={cn("sm:w-fit", compact && "max-sm:[&_[data-slot=segmented-control-item]]:text-xs sm:[&_[data-slot=segmented-control-item]]:px-2")}
              value={network}
              onValueChange={(value) => setNetwork(value as ChainKey | "all")}
              aria-label={t("pickers.dialog.colNetwork")}
            >
              <SegmentedControlItem value="all">{t("baskets.page.allChains")}</SegmentedControlItem>
              {MAINNET_KEYS.map((key) => (
                <SegmentedControlItem key={key} value={key}>
                  <ChainLabel chain={key} short size={14} className="max-sm:gap-1" />
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
        )}
        <div className={cn("flex items-center gap-3", compact && "flex-auto justify-between")}>
          {compact ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" aria-label={`${t("pickers.dialog.sections")}: ${category(section)}`}>
                  <SectionIcon />
                  {category(section)}
                  <ChevronDownIcon />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup value={section} onValueChange={(v) => setSection(v as PickerSection)}>
                  {sections.map((s) => (
                    <DropdownMenuRadioItem key={s} value={s}>
                      {category(s)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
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
          )}
          {showTrust && (
            <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}>
              <ShieldCheckIcon className={cn("size-3.5", trusted && "text-success")} aria-hidden="true" />
              <label htmlFor={`${id}-top`} className={cn("cursor-pointer", !compact && "max-sm:sr-only")}>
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
    </div>
  );
}

/** The tokens picked so far, each with its way out. */
function PickedTokens({
  tokens,
  networks,
  onRemove,
}: {
  tokens: readonly (PickerTokenRef & { symbol: string })[];
  /** Tokens of several networks can be picked, so each shows its own. */
  networks: boolean;
  onRemove: (key: string) => void;
}) {
  const t = useT();
  if (tokens.length === 0) return null;
  return (
    <ul aria-label={t("pickers.dialog.picked")} className="flex shrink-0 gap-1.5 overflow-x-auto border-t px-3 py-2 [scrollbar-width:thin]">
      {tokens.map((token) => {
        const { chain, address, symbol } = token;
        const key = tokenRefKey(token);
        return (
          <li key={key} className="shrink-0">
            <span className="flex h-7 items-center gap-1.5 rounded-full border pr-1 pl-1.5 text-xs font-medium">
              <TokenIcon chain={chain} asset={address} symbol={symbol} size="xs" />
              {symbol}
              {networks && <ChainIcon chain={chain} size={12} />}
              <button
                type="button"
                aria-label={t("pickers.dialog.unpick", { symbol })}
                onClick={() => onRemove(key)}
                className="flex size-5 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <XIcon className="size-3" />
              </button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function safeRecent(chain: ChainKey): string[] {
  try {
    return readRecent(localStorage, chain);
  } catch {
    return [];
  }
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
