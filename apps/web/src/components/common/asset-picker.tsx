import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowDownUpIcon,
  CheckIcon,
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
import { CHAINS, NATIVE, TRUSTED_RANK_MAX, type ChainKey, type Token } from "@diversify/shared";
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
import { useImportToken, useInfiniteTokens, useToken, useTokensByAddress } from "@/hooks/use-tokens";
import { formatCompactUsd, formatPct, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName, stockPremiumPct } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { useLiquidityLookup, type LiquidityView, type LookupState } from "@/hooks/use-liquidity";
import { ChainIcon, ChainLabel } from "./chain-icon";
import { LiquidityLabel } from "./liquidity-chip";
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
  toggleSelection,
  tokenIssuer,
} from "./token-picker-model";

/** One token, picked and done; or several, collected and added in one go (a basket). */
export type AssetPickerSelection =
  | { mode: "single"; value: string | null; onPick: (asset: string) => void }
  | {
      mode: "multi";
      /** Tokens already held: marked, and never picked twice. */
      taken: readonly string[];
      /** How many tokens can still be added. */
      room: number;
      /** The most that can be held, for the message when full. */
      max: number;
      onAdd: (assets: string[]) => void;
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
 * The one place a token is chosen, everywhere in the app: a compact dialog on a computer, a sheet from the bottom on a
 * phone. One search (symbol, company name or address), quick sections, one sort, "Top 1000 only". A row shows what
 * tells tokens apart (symbol, name, issuer, liquidity) and the warnings that matter; nothing opens or folds. The
 * keyboard works from the search box: arrows move, Enter picks, Ctrl+Enter adds the picked tokens.
 */
export function AssetPicker(props: AssetPickerProps) {
  const t = useT();
  const searchRef = useRef<HTMLInputElement>(null);
  const multi = props.selection.mode === "multi";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className={cn(
          "flex h-[min(48rem,90dvh)] flex-col gap-0 p-0 sm:max-w-2xl",
          // A phone gets a sheet from the bottom, as wide as the screen.
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:h-[92dvh] max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none",
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <DialogHeader className="flex-row items-center gap-2 px-4 pt-3.5 pb-0 pr-14">
          <DialogTitle className="text-sm font-semibold">{props.title}</DialogTitle>
          {/* The list is this chain's: the basket's own, picked before. Another chain is the engine's to choose (Find an asset). */}
          <ChainLabel chain={props.chain} size={14} className="text-xs text-muted-foreground" />
          <DialogDescription className="sr-only">{multi ? t("pickers.dialog.description") : t("pickers.dialog.descriptionOne")}</DialogDescription>
        </DialogHeader>
        {props.open && <Picker {...props} searchRef={searchRef} />}
      </DialogContent>
    </Dialog>
  );
}

function Picker({ chain, selection, assetClass, coin, onOpenChange, searchRef }: AssetPickerProps & { searchRef: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const id = useId();
  const ranked = !CHAINS[chain].testnet;
  const multi = selection.mode === "multi";
  const sections = sectionsFor(assetClass);
  const [search, setSearch] = useState("");
  const [section, setSection] = useState<PickerSection>("all");
  const [sort, setSort] = useState<PickerSort>(ranked && assetClass !== "stock" ? "rank" : "liquidity");
  const [trusted, setTrusted] = useState(trustedPreference);
  const [selected, setSelected] = useState<string[]>([]);
  // Symbols of the picked tokens, for the chips above the footer; the list may have scrolled past them.
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(new Map());
  const [active, setActive] = useState(0);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [recent] = useState(() => (typeof localStorage === "undefined" ? [] : safeRecent(chain)));
  const q = useDebounced(search.trim(), 250);

  const baseQuery = sectionQuery(section, { chain, q, sort, trusted, ranked, limit: PAGE_SIZE });
  const query = baseQuery && assetClass ? { ...baseQuery, assetClass } : baseQuery;
  const main = useInfiniteTokens(query ?? {}, { enabled: query !== null });
  const mainItems = useMemo(() => (main.data?.pages ?? []).flatMap((p) => p.items), [main.data]);
  const hiddenCount = section === "popular" ? 0 : (main.data?.pages[0]?.hidden ?? 0);
  // What "Top N only" hides, listed after the rest once every trusted match is loaded.
  const hidden = useInfiniteTokens(
    { ...query, trusted: undefined, untrusted: true },
    { enabled: query !== null && hiddenCount > 0 && !main.hasNextPage && !main.isPlaceholderData },
  );
  const hiddenItems = useMemo(() => (hiddenCount > 0 ? (hidden.data?.pages ?? []).flatMap((p) => p.items) : []), [hidden.data, hiddenCount]);
  const recentTokens = useTokensByAddress(chain, section === "recent" ? recent : []);

  const native = useMemo(() => {
    if (assetClass === "stock" || (section !== "all" && section !== "popular")) return null;
    return coin === "native" ? coinMatch(chain, q) : coin === "wrapped" ? nativeMatch(chain, q) : null;
  }, [assetClass, section, coin, chain, q]);
  const nativeToken = useToken(chain, native && native.address !== NATIVE ? native.address : undefined);
  const taken = selection.mode === "multi" ? selection.taken : [];
  const takenKeys = useMemo(() => new Set(taken.map((a) => assetKey(chain, a))), [taken, chain]);
  const room = selection.mode === "multi" ? selection.room : 1;

  const built = useMemo(() => {
    if (section === "recent") return buildEntries(recentTokens.filter((tk) => matchesText(tk, q)));
    return buildEntries(mainItems, { native }).map((e) => (e.kind === "native" && !e.token ? { ...e, token: nativeToken.data ?? null } : e));
  }, [section, recentTokens, q, mainItems, native, nativeToken.data]);
  // Everything at once is grouped by kind, what the owner picks first; a quick section is one kind or the owner's own list.
  const groups = useMemo(() => pickerGroups(built, { section, q }), [section, q, built]);
  const entries = useMemo(() => groups.flatMap((g) => g.entries), [groups]);
  const hiddenEntries = useMemo(
    () => buildEntries(hiddenItems, { exclude: new Set([...mainItems.map((tk) => assetKey(chain, tk.address)), ...(native ? [native.address] : [])]) }),
    [hiddenItems, mainItems, native, chain],
  );
  const options = useMemo(() => [...optionsOf(entries), ...optionsOf(hiddenEntries)], [entries, hiddenEntries]);
  // The last measurement of each listed catalog token (the server refuses a request naming one it doesn't have); looking queues nothing.
  const liquidity = useLiquidityLookup([
    ...(section === "recent" ? recentTokens : mainItems),
    ...hiddenItems,
    // The coin's wrapped token, when the catalog page didn't carry it.
    ...(native && nativeToken.data ? [nativeToken.data] : []),
  ]);
  const optionId = (i: number) => `${id}-option-${i}`;
  const indexOf = new Map(options.map((o, i) => [o.key, i]));
  const activeIndex = Math.min(active, options.length - 1);
  const current = options[activeIndex];
  const activeId = current ? optionId(activeIndex) : undefined;

  // A new search, section or sort starts from the top of its results.
  useEffect(() => {
    setActive(0);
    listEl?.scrollTo({ top: 0 });
  }, [q, section, sort, trusted, listEl]);
  // Keep the row the keyboard is on in view; the list loads more when its end shows.
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const selectedKeys = new Set(selected.map((a) => assetKey(chain, a)));
  const full = selected.length >= room;
  const importToken = useImportToken();
  const canImport = looksLikeAddress(q) && !options.some((o) => assetKey(chain, o.address) === assetKey(chain, q)) && !main.isFetching && section !== "recent";

  function remember(addresses: readonly string[]) {
    try {
      rememberRecent(localStorage, chain, addresses);
    } catch {
      // Storage blocked: Recent is a convenience.
    }
  }

  function choose(address: string, symbol: string) {
    if (selection.mode === "single") {
      // The coin is not a catalog token, so it is not kept in Recent.
      if (address !== NATIVE) remember([address]);
      selection.onPick(address);
      onOpenChange(false);
      return;
    }
    setLabels((m) => new Map(m).set(assetKey(chain, address), symbol));
    setSelected((s) => toggleSelection(s, address, { chain, taken: takenKeys, room }));
  }

  function add() {
    if (selection.mode !== "multi" || selected.length === 0) return;
    remember(selected);
    selection.onAdd(selected);
    onOpenChange(false);
  }

  function changeTrusted(next: boolean) {
    trustedPreference = next;
    setTrusted(next);
  }

  async function importAndPick() {
    try {
      const token = await importToken.mutateAsync({ chain, address: q });
      choose(token.address, token.symbol);
    } catch {
      // The error is shown under the list.
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const last = options.length - 1;
    const move = (to: number) => {
      e.preventDefault();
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
      if (!takenKeys.has(assetKey(chain, current.address))) choose(current.address, current.symbol);
    }
  }

  const rowProps = (option: PickerOption): RowState => {
    const index = indexOf.get(option.key) ?? 0;
    const key = assetKey(chain, option.address);
    const isTaken = takenKeys.has(key);
    const picked = selection.mode === "single" ? selection.value !== null && assetKey(chain, selection.value) === key : selectedKeys.has(key);
    return {
      id: optionId(index),
      active: index === activeIndex,
      multi,
      picked,
      taken: isTaken,
      disabled: isTaken || (multi && !picked && full),
      onPick: () => {
        setActive(index);
        choose(option.address, option.symbol);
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
      <div className="flex shrink-0 flex-col gap-2 border-b px-3 pt-3 pb-2">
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
              className="h-9 w-full rounded-md border border-input bg-muted/40 pr-8 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-foreground/30 focus-visible:bg-transparent"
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
                    className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground data-[state=on]:bg-muted data-[state=on]:font-medium data-[state=on]:text-foreground"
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
        <div aria-hidden="true" className="sticky top-0 z-10 flex justify-between bg-popover/95 px-4 py-1.5 text-[11px] text-muted-foreground backdrop-blur-sm">
          <span>{t("pickers.dialog.colToken")}</span>
          <span>{t("pickers.dialog.colLiquidity")}</span>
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
                <div id={`${id}-kind-${g.kind}`} className="px-4 pt-2.5 pb-1 text-xs font-medium text-muted-foreground">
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
                <span className="font-medium">{t.plural("pickers.dialog.hidden", hiddenCount, { n: TRUSTED_RANK_MAX })}</span>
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

      {selection.mode === "multi" && (
        <>
          {selected.length > 0 && (
            <ul aria-label={t("pickers.dialog.picked")} className="flex shrink-0 gap-1.5 overflow-x-auto border-t px-3 py-2 [scrollbar-width:thin]">
              {selected.map((address) => {
                const symbol = labels.get(assetKey(chain, address)) ?? shortMiddle(address, 4, 4);
                return (
                  <li key={address} className="shrink-0">
                    <span className="flex h-7 items-center gap-1.5 rounded-full border pr-1 pl-1.5 text-xs font-medium">
                      <TokenIcon chain={chain} asset={address} symbol={symbol} size="xs" />
                      {symbol}
                      <button
                        type="button"
                        aria-label={t("pickers.dialog.unpick", { symbol })}
                        onClick={() => setSelected((s) => s.filter((a) => a !== address))}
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
          <DialogFooter className="mx-0 mb-0 flex-row flex-wrap items-center justify-end gap-2 rounded-b-xl px-3 py-2.5 max-sm:rounded-none">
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
          {...rowProps({ key: e.key, address: e.native.address, symbol: e.native.coin })}
          symbol={e.native.coin}
          secondary={own ? t("pickers.nativeCoin") : t("pickers.dialog.heldAs", { wrapped: e.native.symbol, coin: e.native.coin })}
          token={own ? null : e.token}
          ranked={ranked}
          liquidity={own || !e.token ? undefined : liquidity(chain, e.token.address)}
          icon={<TokenIcon chain={chain} asset={NATIVE} symbol={e.native.coin} />}
        />
      );
    }
    if (e.kind === "token") return <TokenRow key={e.key} token={e.token} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />;
    const head = `${id}-${e.key}`;
    return (
      <div key={e.key} role="group" aria-labelledby={head} className="flex flex-col">
        <div id={head} className="px-4 pt-2 pb-0.5 text-[11px] font-medium text-muted-foreground">
          {e.company ? t("pickers.dialog.stockGroup", { name: e.company, ticker: e.ticker }) : e.ticker} &middot;{" "}
          {t.plural("pickers.dialog.issuers", e.tokens.length)}
        </div>
        {e.tokens.map((token) => (
          <TokenRow key={token.address} token={token} ranked={ranked} rowProps={rowProps} liquidity={liquidity} />
        ))}
      </div>
    );
  });
}

function TokenRow({ token, ranked, rowProps, liquidity }: { token: Token; ranked: boolean; rowProps: (o: PickerOption) => RowState; liquidity: Lookup }) {
  const issuer = issuerName(tokenIssuer(token));
  return (
    <Row
      {...rowProps({ key: token.address, address: token.address, symbol: token.symbol })}
      symbol={token.symbol}
      secondary={token.name}
      issuer={issuer}
      token={token}
      ranked={ranked}
      liquidity={liquidity(token.chain, token.address)}
      icon={<TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} />}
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
  symbol,
  secondary,
  issuer = null,
  icon,
  token,
  ranked,
  liquidity,
}: RowState & {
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
        "flex min-h-14 shrink-0 cursor-pointer items-center gap-3 px-4 py-2 text-sm select-none hover:bg-muted/50 data-active:bg-muted",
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
      {/* The chain on every row, as a mark on the token's icon: the list is one chain's, so a word per row would only repeat. */}
      <span className="relative shrink-0">
        {icon}
        {token && (
          <span className="absolute -right-1 -bottom-1 flex rounded-full bg-popover p-px">
            <ChainIcon chain={token.chain} size={12} />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{symbol}</span>
          {token && <RiskMarks token={token} ranked={ranked} />}
        </span>
        {/* The issuer first: on a phone the name is cut, and the issuer is what tells one stock's tokens apart. */}
        <span className="flex min-w-0 gap-1 text-xs text-muted-foreground">
          {issuer && <span className="shrink-0 font-medium text-foreground/80">{issuer} ·</span>}
          <span className="truncate">{secondary}</span>
        </span>
      </span>
      <span className="flex max-w-[45%] shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground tabular-nums">
        {taken ? (
          <span>{t("pickers.dialog.inBasket")}</span>
        ) : (
          <>
            {token && <LiquidityLabel profile={liquidity?.profile} state={liquidity?.state ?? "loading"} className="max-w-full justify-end" />}
            {(pools !== null || premium !== null) && (
              <span className="flex flex-wrap justify-end gap-x-2">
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
      {!multi && <CheckIcon className={cn("size-4 shrink-0 text-primary", !picked && "invisible")} aria-hidden="true" />}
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
