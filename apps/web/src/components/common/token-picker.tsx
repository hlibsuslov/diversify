import { useEffect, useMemo, useState } from "react";
import { CheckIcon, ChevronsUpDownIcon, DownloadIcon, ShieldCheckIcon } from "lucide-react";
import { CHAINS, NATIVE, TRUSTED_RANK_MAX, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDebounced } from "@/hooks/use-debounced";
import { useAssetMeta, useImportToken, useInfiniteTokens } from "@/hooks/use-tokens";
import { formatCompactUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { PROVIDER_NAME } from "@/lib/stocks";
import { isThinLiquidity } from "@/lib/token-check";
import { cn } from "@/lib/utils";
import { ContractCheckMenu } from "./contract-check";
import { contractNotes, useNoteLabel } from "./status-badges";
import { TokenIcon } from "./token-icon";

interface TokenPickerProps {
  chain: ChainKey | undefined;
  /** Token address / mint, or "native". */
  value: string | null;
  onChange: (asset: string) => void;
  allowNative?: boolean;
  /** Lock the list to crypto or to tokenized stocks. Without it the picker offers an All / Crypto / Stocks switch. */
  assetClass?: Token["assetClass"];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  className?: string;
}

const PAGE_SIZE = 50;

type ClassFilter = "all" | Token["assetClass"];

const looksLikeAddress = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);

/** "Top 1000 only" is a safety choice, so a picker opened later starts the way the last one was left. */
let trustedPreference = true;

/**
 * Searchable token combobox backed by the token catalog: one list for crypto and tokenized stocks, an
 * All / Crypto / Stocks switch, and by default only the trusted universe (top 1000 by market cap plus
 * stocks from xStocks and Ondo). Unknown pasted addresses can be imported in place, with a warning.
 */
export function TokenPicker({ chain, value, onChange, allowNative = false, assetClass, placeholder, disabled, id, invalid, className }: TokenPickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ClassFilter>("all");
  const [trusted, setTrusted] = useState(trustedPreference);
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const q = useDebounced(search.trim(), 250);
  // Market-cap ranks exist for the real chains only; test chains list everything.
  const ranked = chain !== undefined && !CHAINS[chain].testnet;
  const onlyTrusted = ranked && trusted;
  const cls = assetClass ?? (filter === "all" ? undefined : filter);
  const list = useInfiniteTokens(
    {
      ...(chain && { chain }),
      ...(cls && { assetClass: cls }),
      ...(onlyTrusted && { trusted: true }),
      ...(q && { q }),
      sort: cls === "stock" ? "liquidity" : "rank",
      limit: PAGE_SIZE,
    },
    { enabled: open && Boolean(chain) },
  );
  const importToken = useImportToken();
  const selected = useAssetMeta(chain ?? "mock", chain ? value : null);
  // Offset paging can repeat a row when the catalog changes between pages; keep the first copy.
  const items = useMemo(() => [...new Map((list.data?.pages ?? []).flatMap((p) => p.items).map((t) => [t.address, t] as const)).values()], [list.data]);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage } = list;

  // Load the next page when the end of the list scrolls into view.
  useEffect(() => {
    if (!listEl || !sentinel || !hasNextPage || isFetchingNextPage || isFetchNextPageError || isPlaceholderData) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void fetchNextPage();
      },
      { root: listEl, rootMargin: "0px 0px 160px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [listEl, sentinel, hasNextPage, isFetchingNextPage, isFetchNextPageError, isPlaceholderData, fetchNextPage]);

  // A new search or filter starts from the top of its results.
  useEffect(() => {
    listEl?.scrollTo({ top: 0 });
  }, [q, cls, onlyTrusted, listEl]);

  const canImport = Boolean(chain) && looksLikeAddress(q) && !items.some((t) => t.address.toLowerCase() === q.toLowerCase());
  const nativeMeta = chain ? CHAINS[chain] : null;
  const showNative = allowNative && cls !== "stock" && nativeMeta && (!q || nativeMeta.nativeSymbol.toLowerCase().includes(q.toLowerCase()));

  function changeTrusted(next: boolean) {
    trustedPreference = next;
    setTrusted(next);
  }

  function pick(asset: string) {
    onChange(asset);
    setOpen(false);
    setSearch("");
  }

  async function importAndPick() {
    if (!chain) return;
    try {
      const token = await importToken.mutateAsync({ chain, address: q });
      pick(token.address);
    } catch (err) {
      // Error text is shown below the list; nothing else to do here.
      void err;
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-invalid={invalid || undefined}
          disabled={disabled || !chain}
          className={cn("w-full justify-between font-normal", className)}
        >
          {value && selected ? (
            <span className="flex min-w-0 items-center gap-2">
              <TokenIcon chain={chain!} asset={value!} symbol={selected.symbol} size="sm" />
              <span className="font-medium">{selected.symbol}</span>
              {!selected.isNative && <span className="truncate font-mono text-xs text-muted-foreground">{shortMiddle(value, 5, 4)}</span>}
            </span>
          ) : value ? (
            <span className="truncate font-mono text-xs">{shortMiddle(value, 6, 4)}</span>
          ) : (
            <span className="text-muted-foreground">{chain ? (placeholder ?? t("pickers.selectToken")) : t("pickers.pickWalletFirst")}</span>
          )}
          <ChevronsUpDownIcon className="ml-2 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
        <Command shouldFilter={false}>
          {(!assetClass || ranked) && (
            <div className="flex items-center justify-between gap-2 p-1 pb-0">
              {!assetClass ? (
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={filter}
                  onValueChange={(v) => v && setFilter(v as ClassFilter)}
                  aria-label={t("pickers.assetClass")}
                >
                  <ToggleGroupItem value="all">{t("pickers.all")}</ToggleGroupItem>
                  <ToggleGroupItem value="crypto">{t("pickers.crypto")}</ToggleGroupItem>
                  <ToggleGroupItem value="stock">{t("pickers.stocks")}</ToggleGroupItem>
                </ToggleGroup>
              ) : (
                <span />
              )}
              {ranked && (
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
          )}
          <CommandInput placeholder={t("pickers.tokenSearch")} value={search} onValueChange={setSearch} autoFocus />
          <CommandList ref={setListEl} className="max-h-[min(22.5rem,calc(var(--radix-popover-content-available-height)-7rem))]">
            {list.isFetching && items.length === 0 && (
              <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground" role="status">
                <Spinner /> {t("common.searching")}
              </div>
            )}
            {list.isError && items.length === 0 && <p className="p-3 text-xs text-danger">{t("pickers.tokensLoadError")}</p>}
            {!list.isFetching &&
              !list.isError &&
              !showNative &&
              !canImport &&
              items.length === 0 &&
              (onlyTrusted ? (
                <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted-foreground">
                  <p>{t("pickers.noTopMatch", { n: TRUSTED_RANK_MAX })}</p>
                  <Button type="button" variant="outline" size="sm" onClick={() => changeTrusted(false)}>
                    {t("pickers.searchAllTokens")}
                  </Button>
                </div>
              ) : (
                <CommandEmpty>{t("pickers.noTokensMatch")}</CommandEmpty>
              ))}
            {(showNative || items.length > 0) && (
              <CommandGroup>
                {showNative && nativeMeta && (
                  <CommandItem value={NATIVE} onSelect={() => pick(NATIVE)}>
                    <TokenIcon chain={chain!} asset={NATIVE} symbol={nativeMeta.nativeSymbol} size="sm" />
                    <span className="font-medium">{nativeMeta.nativeSymbol}</span>
                    <span className="text-xs text-muted-foreground">{t("pickers.nativeCoin")}</span>
                    {value === NATIVE && <CheckIcon className="ml-auto" />}
                  </CommandItem>
                )}
                {items.map((t) => (
                  <TokenOption
                    key={t.address}
                    token={t}
                    warnUnranked={ranked}
                    selected={value?.toLowerCase() === t.address.toLowerCase()}
                    onSelect={() => pick(t.address)}
                  />
                ))}
              </CommandGroup>
            )}
            {hasNextPage && (
              <div
                ref={setSentinel}
                className="flex min-h-px items-center justify-center gap-2 py-2 text-xs text-muted-foreground"
                role={isFetchingNextPage ? "status" : undefined}
              >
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
            )}
            {canImport && (
              <CommandGroup heading={ranked ? t("pickers.notTop", { n: TRUSTED_RANK_MAX }) : t("pickers.notInCatalog")}>
                <CommandItem value={`import-${q}`} onSelect={() => void importAndPick()} disabled={importToken.isPending}>
                  {importToken.isPending ? <Spinner /> : <DownloadIcon />}
                  <span>
                    {t("pickers.import")} <span className="font-mono text-xs">{shortMiddle(q, 6, 4)}</span>
                  </span>
                </CommandItem>
                {ranked && <p className="px-2 pb-1.5 text-xs text-warning">{t("pickers.notTopImportWarning", { n: TRUSTED_RANK_MAX })}</p>}
              </CommandGroup>
            )}
            {importToken.isError && <p className="p-3 text-xs text-danger">{importToken.error.message}</p>}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const BADGE = "h-4 px-1 text-[10px]";

/** Every token can be picked: risk is the owner's call. Thin liquidity and contract notes are shown, not enforced. */
function TokenOption({ token, warnUnranked, selected, onSelect }: { token: Token; warnUnranked: boolean; selected: boolean; onSelect: () => void }) {
  const t = useT();
  const noteLabel = useNoteLabel();
  const stock = token.assetClass === "stock" ? token.stock : null;
  const notes = contractNotes(token.risk).map(noteLabel);
  return (
    <CommandItem value={token.address} onSelect={onSelect} className="gap-2">
      <TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="sm" />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{token.symbol}</span>
          {token.rank !== null && (
            <Badge variant="neutral" className={cn(BADGE, "tabular-nums")} title={t("pickers.rankTitle", { rank: token.rank })}>
              #{token.rank}
            </Badge>
          )}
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
          {warnUnranked && token.assetClass === "crypto" && token.rank === null && (
            <Badge variant="warning" className={BADGE}>
              {t("pickers.notTop", { n: TRUSTED_RANK_MAX })}
            </Badge>
          )}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {t("pickers.tokenMeta", { name: token.name, liquidity: formatCompactUsd(token.market?.liquidityUsd) })}
        </span>
        {notes.length > 0 && <span className="truncate text-xs text-muted-foreground">{t("pickers.notes", { list: notes.join(", ") })}</span>}
        {isThinLiquidity(token) && <span className="text-xs text-warning">{t("pickers.thinLiquidity")}</span>}
      </span>
      <ContractCheckMenu token={token} iconOnly />
      {selected && <CheckIcon />}
    </CommandItem>
  );
}
