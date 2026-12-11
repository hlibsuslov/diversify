import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { CheckIcon, ChevronDownIcon, DownloadIcon, SearchIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { CHAINS, NATIVE, TRUSTED_RANK_MAX, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDebounced } from "@/hooks/use-debounced";
import { useImportToken, useInfiniteTokens, useToken, useTokensByAddress } from "@/hooks/use-tokens";
import { formatCompactUsd, formatPct, formatPriceUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME, stockPremiumPct } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { contractNotes, useNoteLabel } from "./status-badges";
import { TokenIcon } from "./token-icon";
import {
  assetKey,
  buildEntries,
  effectiveSort,
  matchesText,
  nativeMatch,
  optionsOf,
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
} from "./token-picker-model";

export interface TokenPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chain: ChainKey;
  /** Tokens the basket already holds: marked, and never picked twice. */
  taken: readonly string[];
  /** How many tokens can still be added. */
  room: number;
  /** The most a basket holds, for the message when it is full. */
  max: number;
  /** The picked token addresses, in the order they were picked; the coin comes as its wrapped token. */
  onAdd: (addresses: string[]) => void;
}

const PAGE_SIZE = 50;
const looksLikeAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** "Top 1000 only" is a safety choice, so a picker opened later starts the way the last one was left. */
let trustedPreference = true;

/**
 * Picks several tokens for a basket at once: a wide dialog on a computer, a sheet from the bottom on a phone. One search
 * box (symbol, company name or address), quick sections, a sort, and "Top 1000 only" with the matches it hides listed
 * after the rest. The keyboard works from the search box: arrows move, Enter picks, Right arrow shows a row's details.
 * Places that pick a single token (send, withdraw, trigger assets) keep the compact TokenPicker.
 */
export function TokenPickerDialog(props: TokenPickerDialogProps) {
  const t = useT();
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className={cn(
          "flex max-h-[95dvh] flex-col gap-0 p-0 sm:max-w-3xl",
          // A phone gets a sheet from the bottom, as wide as the screen.
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:h-[92dvh] max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none",
        )}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <DialogHeader className="gap-1 border-b p-4 pr-12">
          <DialogTitle className="text-base">{t("pickers.dialog.title")}</DialogTitle>
          <DialogDescription>{t("pickers.dialog.description")}</DialogDescription>
        </DialogHeader>
        {props.open && <Picker {...props} searchRef={searchRef} />}
      </DialogContent>
    </Dialog>
  );
}

function Picker({ chain, taken, room, max, onAdd, onOpenChange, searchRef }: TokenPickerDialogProps & { searchRef: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const id = useId();
  const ranked = !CHAINS[chain].testnet;
  const [search, setSearch] = useState("");
  const [section, setSection] = useState<PickerSection>("all");
  const [sort, setSort] = useState<PickerSort>(ranked ? "rank" : "liquidity");
  const [trusted, setTrusted] = useState(trustedPreference);
  const [selected, setSelected] = useState<string[]>([]);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [recent] = useState(() => (typeof localStorage === "undefined" ? [] : safeRecent(chain)));
  const q = useDebounced(search.trim(), 250);

  const query = sectionQuery(section, { chain, q, sort, trusted, ranked, limit: PAGE_SIZE });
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

  const native = useMemo(() => (section === "all" || section === "popular" ? nativeMatch(chain, q) : null), [section, chain, q]);
  const nativeToken = useToken(chain, native?.address);
  const takenKeys = useMemo(() => new Set(taken.map((a) => assetKey(chain, a))), [taken, chain]);

  const entries = useMemo(() => {
    if (section === "recent") return buildEntries(recentTokens.filter((tk) => matchesText(tk, q)));
    return buildEntries(mainItems, { native }).map((e) => (e.kind === "native" && !e.token ? { ...e, token: nativeToken.data ?? null } : e));
  }, [section, recentTokens, q, mainItems, native, nativeToken.data]);
  const hiddenEntries = useMemo(
    () => buildEntries(hiddenItems, { exclude: new Set([...mainItems.map((tk) => assetKey(chain, tk.address)), ...(native ? [native.address] : [])]) }),
    [hiddenItems, mainItems, native, chain],
  );
  const options = useMemo(() => [...optionsOf(entries), ...optionsOf(hiddenEntries)], [entries, hiddenEntries]);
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

  const toggle = (option: PickerOption) => setSelected((s) => toggleSelection(s, option.address, { chain, taken: takenKeys, room }));
  const flip = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  function changeTrusted(next: boolean) {
    trustedPreference = next;
    setTrusted(next);
  }

  function add() {
    if (selected.length === 0) return;
    try {
      rememberRecent(localStorage, chain, selected);
    } catch {
      // Storage blocked: Recent is a convenience.
    }
    onAdd(selected);
    onOpenChange(false);
  }

  async function importAndPick() {
    try {
      const token = await importToken.mutateAsync({ chain, address: q });
      setSelected((s) => toggleSelection(s, token.address, { chain, taken: takenKeys, room }));
    } catch {
      // The error is shown under the list.
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const caretAtEnd = e.currentTarget.selectionStart === e.currentTarget.value.length && e.currentTarget.selectionEnd === e.currentTarget.value.length;
    const last = options.length - 1;
    const move = (to: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(last, to)));
    };
    if (e.key === "ArrowDown") move(activeIndex + 1);
    else if (e.key === "ArrowUp") move(activeIndex - 1);
    else if (e.key === "PageDown") move(activeIndex + 10);
    else if (e.key === "PageUp") move(activeIndex - 10);
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      add();
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      toggle(current);
    } else if (e.key === "ArrowRight" && caretAtEnd && current && !expanded.has(current.key)) {
      e.preventDefault();
      flip(current.key);
    } else if (e.key === "ArrowLeft" && current && expanded.has(current.key)) {
      e.preventDefault();
      flip(current.key);
    }
  }

  const rowProps = (option: PickerOption) => {
    const index = indexOf.get(option.key) ?? 0;
    const key = assetKey(chain, option.address);
    const isTaken = takenKeys.has(key);
    const picked = selectedKeys.has(key);
    return {
      id: optionId(index),
      active: index === activeIndex,
      picked,
      taken: isTaken,
      disabled: isTaken || (!picked && full),
      expanded: expanded.has(option.key),
      onPick: () => {
        setActive(index);
        toggle(option);
      },
      onExpand: () => {
        setActive(index);
        flip(option.key);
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
      <div className="flex shrink-0 flex-col gap-2 border-b p-3">
        <div className="relative">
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
            className="h-9 w-full rounded-md border border-input bg-transparent pr-3 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          />
        </div>
        <p id={`${id}-keys`} className="sr-only">
          {t("pickers.dialog.keys")}
        </p>
        <div className="-mx-3 overflow-x-auto px-3">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={section}
            onValueChange={(v) => v && setSection(v as PickerSection)}
            aria-label={t("pickers.dialog.sections")}
          >
            {PICKER_SECTIONS.map((s) => (
              <ToggleGroupItem key={s} value={s}>
                {t(`pickers.dialog.${s}`)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={sortNow}
            onValueChange={(v) => v && setSort(v as PickerSort)}
            aria-label={t("pickers.dialog.sortBy")}
            disabled={section === "recent"}
          >
            <ToggleGroupItem value="rank" disabled={!ranked || section === "stocks"}>
              {t("pickers.dialog.sortRank")}
            </ToggleGroupItem>
            <ToggleGroupItem value="liquidity">{t("pickers.dialog.sortLiquidity")}</ToggleGroupItem>
            <ToggleGroupItem value="symbol">{t("pickers.dialog.sortName")}</ToggleGroupItem>
          </ToggleGroup>
          {showTrust && (
            <Toggle
              variant="outline"
              size="sm"
              pressed={trusted}
              onPressedChange={changeTrusted}
              aria-label={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}
              title={t("pickers.topOnlyLabel", { n: TRUSTED_RANK_MAX })}
            >
              <ShieldCheckIcon />
              {t("pickers.topOnly", { n: TRUSTED_RANK_MAX })}
            </Toggle>
          )}
        </div>
      </div>

      <div ref={setListEl} className="h-[70dvh] min-h-0 overflow-y-auto overscroll-contain max-sm:h-auto max-sm:flex-1">
        {loading && (
          <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground" role="status">
            <Spinner /> {t("common.searching")}
          </div>
        )}
        {main.isError && mainItems.length === 0 && <p className="p-4 text-sm text-danger">{t("pickers.tokensLoadError")}</p>}
        {empty && !canImport && <p className="p-4 text-center text-sm text-muted-foreground">{emptyText}</p>}
        <div id={`${id}-list`} role="listbox" aria-multiselectable="true" aria-label={t("pickers.dialog.list")} className="flex flex-col py-1">
          <Entries entries={entries} chain={chain} ranked={ranked} rowProps={rowProps} />
          <LoadMore root={listEl} list={main} />
          {hiddenCount > 0 && !main.hasNextPage && (
            <div role="group" aria-labelledby={`${id}-hidden`} className="mt-1 flex flex-col border-t pt-1">
              <div id={`${id}-hidden`} className="flex flex-col gap-0.5 px-3 pt-2 pb-1">
                <span className="flex items-center gap-1.5 text-xs font-medium text-warning">
                  <ShieldAlertIcon className="size-3.5" aria-hidden="true" />
                  {t.plural("pickers.dialog.hidden", hiddenCount, { n: TRUSTED_RANK_MAX })}
                </span>
                <span className="text-xs text-muted-foreground">{t("pickers.dialog.hiddenNote")}</span>
              </div>
              <Entries entries={hiddenEntries} chain={chain} ranked={ranked} rowProps={rowProps} />
              {hidden.isFetching && hiddenItems.length === 0 && (
                <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground" role="status">
                  <Spinner /> {t("common.searching")}
                </div>
              )}
              <LoadMore root={listEl} list={hidden} />
            </div>
          )}
        </div>
        {canImport && (
          <div className="flex flex-col gap-1.5 border-t p-3">
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => void importAndPick()} disabled={importToken.isPending}>
              {importToken.isPending ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
              {t("pickers.import")} <span className="font-mono text-xs">{shortMiddle(q, 6, 4)}</span>
            </Button>
            {ranked && <p className="text-xs text-warning">{t("pickers.notTopImportWarning", { n: TRUSTED_RANK_MAX })}</p>}
            {importToken.isError && <p className="text-xs text-danger">{importToken.error.message}</p>}
          </div>
        )}
      </div>

      <DialogFooter className="mx-0 mb-0 flex-wrap items-center rounded-b-xl max-sm:flex-row max-sm:justify-end max-sm:rounded-none">
        <p className="mr-auto text-sm text-muted-foreground tabular-nums max-sm:w-full" aria-live="polite">
          {room === 0
            ? t("pickers.dialog.full", { max })
            : selected.length > 0
              ? `${t.plural("pickers.dialog.selected", selected.length)} · ${t.plural("pickers.dialog.room", room - selected.length)}`
              : t.plural("pickers.dialog.room", room)}
        </p>
        {selected.length > 0 && (
          <Button type="button" variant="ghost" onClick={() => setSelected([])}>
            {t("pickers.dialog.clear")}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {t("common.cancel")}
        </Button>
        <Button type="button" onClick={add} disabled={selected.length === 0}>
          {selected.length > 0 ? t.plural("pickers.dialog.add", selected.length) : t("pickers.dialog.addNone")}
        </Button>
      </DialogFooter>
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
  picked: boolean;
  taken: boolean;
  disabled: boolean;
  expanded: boolean;
  onPick: () => void;
  onExpand: () => void;
}

function Entries({
  entries,
  chain,
  ranked,
  rowProps,
}: {
  entries: readonly PickerEntry[];
  chain: ChainKey;
  ranked: boolean;
  rowProps: (o: PickerOption) => RowState;
}) {
  const t = useT();
  const id = useId();
  return entries.map((e) => {
    if (e.kind === "native") {
      return (
        <Row key={e.key} {...rowProps({ key: e.key, address: e.native.address, symbol: e.native.coin })} token={e.token} ranked={ranked}>
          <TokenIcon chain={chain} asset={NATIVE} symbol={e.native.coin} size="sm" />
          <RowText
            symbol={e.native.coin}
            name={t("pickers.dialog.heldAs", { wrapped: e.native.symbol, coin: e.native.coin })}
            badges={
              <Badge variant="neutral" className={BADGE}>
                {t("pickers.nativeCoin")}
              </Badge>
            }
          />
        </Row>
      );
    }
    if (e.kind === "token") {
      return (
        <Row key={e.key} {...rowProps({ key: e.key, address: e.token.address, symbol: e.token.symbol })} token={e.token} ranked={ranked}>
          <TokenIcon chain={e.token.chain} asset={e.token.address} symbol={e.token.symbol} size="sm" />
          <RowText symbol={e.token.symbol} name={e.token.name} badges={<TokenBadges token={e.token} ranked={ranked} />} />
        </Row>
      );
    }
    const head = `${id}-${e.key}`;
    return (
      <div key={e.key} role="group" aria-labelledby={head} className="flex flex-col">
        <div id={head} className="px-3 pt-2 pb-0.5 text-xs font-medium text-muted-foreground">
          {e.company ? t("pickers.dialog.stockGroup", { name: e.company, ticker: e.ticker }) : e.ticker} &middot;{" "}
          {t.plural("pickers.dialog.issuers", e.tokens.length)}
        </div>
        {e.tokens.map((token) => (
          <Row key={token.address} {...rowProps({ key: token.address, address: token.address, symbol: token.symbol })} token={token} ranked={ranked} nested>
            <TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="sm" />
            <RowText symbol={token.symbol} name={token.name} badges={<TokenBadges token={token} ranked={ranked} />} />
          </Row>
        ))}
      </div>
    );
  });
}

const BADGE = "h-4 px-1 text-[10px]";

function TokenBadges({ token, ranked }: { token: Token; ranked: boolean }) {
  const t = useT();
  const stock = token.assetClass === "stock" ? token.stock : null;
  return (
    <>
      {stock && (
        <Badge variant="info" className={BADGE}>
          {t("status.stock")} &middot; {PROVIDER_NAME[stock.provider]}
        </Badge>
      )}
      {stock?.halted && (
        <Badge variant="danger" className={BADGE}>
          {t("status.halted")}
        </Badge>
      )}
      {token.verified && token.rank === null && !stock && (
        <Badge variant="info" className={BADGE}>
          {t("pickers.verified")}
        </Badge>
      )}
      {ranked && token.assetClass === "crypto" && token.rank === null && (
        <Badge variant="warning" className={BADGE}>
          {t("pickers.notTop", { n: TRUSTED_RANK_MAX })}
        </Badge>
      )}
    </>
  );
}

function RowText({ symbol, name, badges }: { symbol: string; name: string; badges: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col leading-tight">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{symbol}</span>
        {badges}
      </span>
      <span className="truncate text-xs text-muted-foreground">{name}</span>
    </span>
  );
}

/**
 * One row a person can pick. Every token can be picked: risk is the owner's call, so notes and thin liquidity are
 * shown, never enforced. The details open from the keyboard (Right arrow) or the chevron; they hold text only, so the
 * row stays a single option for screen readers.
 */
function Row({
  id,
  active,
  picked,
  taken,
  disabled,
  expanded,
  onPick,
  onExpand,
  token,
  ranked,
  nested,
  children,
}: RowState & {
  token: Token | null;
  ranked: boolean;
  nested?: boolean;
  children: ReactNode;
}) {
  const t = useT();
  const stock = token?.assetClass === "stock" ? token.stock : null;
  const premium = token && stock ? stockPremiumPct(token) : null;
  return (
    <div
      id={id}
      role="option"
      aria-selected={picked}
      aria-disabled={disabled || undefined}
      data-active={active || undefined}
      onClick={() => !disabled && onPick()}
      className={cn(
        "flex cursor-pointer flex-col gap-1 px-3 py-2 text-sm select-none hover:bg-muted/60 data-active:bg-muted",
        nested && "pl-6",
        disabled && !picked && "cursor-default opacity-60",
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
            (picked || taken) && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {(picked || taken) && <CheckIcon className="size-3" />}
        </span>
        {children}
        {taken && (
          <Badge variant="neutral" className={BADGE}>
            {t("pickers.dialog.inBasket")}
          </Badge>
        )}
        <span className="flex shrink-0 flex-col items-end text-xs text-muted-foreground tabular-nums">
          {token?.rank != null ? (
            <span title={t("pickers.rankTitle", { rank: token.rank })}>#{token.rank}</span>
          ) : (
            <span>{t("pickers.dialog.price", { value: formatPriceUsd(token?.market?.priceUsd) })}</span>
          )}
          <span>{t("pickers.dialog.liquidity", { value: formatCompactUsd(token?.market?.liquidityUsd) })}</span>
          {stock && premium !== null && <span>{t("pickers.dialog.premium", { value: formatPct(premium, { sign: true }) })}</span>}
        </span>
        {token && (
          // The chevron is for the mouse; the keyboard opens details with the Right arrow from the search box.
          <span
            aria-hidden="true"
            title={expanded ? t("pickers.dialog.hideDetails") : t("pickers.dialog.showDetails")}
            onClick={(e) => {
              e.stopPropagation();
              onExpand();
            }}
            className="-mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
          >
            <ChevronDownIcon className={cn("size-4 transition-transform", expanded && "rotate-180")} />
          </span>
        )}
      </div>
      {expanded && token && <Details token={token} ranked={ranked} />}
    </div>
  );
}

/** What the catalog already knows; an issuer page is not part of it, so there is no issuer link. */
function Details({ token, ranked }: { token: Token; ranked: boolean }) {
  const t = useT();
  const noteLabel = useNoteLabel();
  const notes = contractNotes(token.risk).map(noteLabel);
  const stock = token.assetClass === "stock" ? token.stock : null;
  const premium = stock ? stockPremiumPct(token) : null;
  return (
    <span className="ml-6.5 flex flex-col gap-0.5 rounded-md bg-background/60 p-2 text-xs text-muted-foreground">
      <span className="sr-only">{t("pickers.dialog.details")}:</span>
      <span>
        {t("pickers.dialog.detailsLiquidity", {
          liquidity: formatCompactUsd(token.market?.liquidityUsd),
          volume: formatCompactUsd(token.market?.volume24hUsd),
        })}
      </span>
      {isThinLiquidity(token) && <span className="text-warning">{t("pickers.thinLiquidity")}</span>}
      {stock && (
        <>
          <span>{t("pickers.dialog.detailsIssuer", { issuer: PROVIDER_NAME[stock.provider] })}</span>
          <span>
            {premium === null
              ? t("pickers.dialog.detailsNoPremium")
              : t("pickers.dialog.detailsPremium", { premium: formatPct(premium, { sign: true }), share: formatPriceUsd(stock.referencePriceUsd) })}
          </span>
        </>
      )}
      <span>{notes.length > 0 ? t("pickers.notes", { list: notes.join(", ") }) : t("pickers.dialog.detailsNoNotes")}</span>
      <span className="font-mono">{ranked ? shortMiddle(token.address, 8, 6) : token.address}</span>
    </span>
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
