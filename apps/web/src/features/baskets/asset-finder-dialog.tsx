import { type RefObject, useRef, useState } from "react";
import { ChevronDownIcon, PanelLeftIcon, SearchIcon, XIcon } from "lucide-react";
import type { AssetCatalogRow, AssetKind, AssetTheme } from "@diversify/shared";
import { OldSources } from "@/components/common/catalog-sources";
import { Button } from "@/components/ui/button";
import { CloseButton } from "@/components/ui/close-button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useT } from "@/lib/i18n";
import { type FinderAdd, FinderDetails } from "./asset-finder-details";
import { FinderFilterPanel } from "./asset-finder-filters";
import { FinderList, walkRows } from "./asset-finder-list";
import { FinderNav } from "./asset-finder-nav";
import { type Finder, useFinder } from "./asset-finder-state";

export type { FinderAdd };

/**
 * Asset first: the owner finds an asset; the engine says which issuer's token on which chain to buy, and why (docs/ASSET_PLACEMENT.md).
 * On its own it only reads. Opened from a basket (`add`, and `open` controlled by the basket's editor), every option can be added to
 * it: a token on another chain than the basket's own becomes a row with that chain.
 *
 * The window has one size, the screen's: a category, a word, a filter, an empty list or an opened asset change only what is inside.
 */
export function AssetFinderDialog({ add, open: openProp, onOpenChange }: { add?: FinderAdd; open?: boolean; onOpenChange?: (open: boolean) => void } = {}) {
  const t = useT();
  const [own, setOwn] = useState(false);
  const controlled = openProp !== undefined;
  const open = controlled ? openProp : own;
  const finder = useFinder(open);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Closed by the basket after an add, or by the dialog itself: either way the next opening starts at the list.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) finder.change({ asset: null });
  }
  const { asset } = finder.view;
  const back = () => {
    finder.change({ asset: null });
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-asset="${CSS.escape(asset?.id ?? "")}"]`)?.focus({ preventScroll: true }));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!controlled) setOwn(o);
        onOpenChange?.(o);
      }}
    >
      {!controlled && (
        <DialogTrigger asChild>
          <Button size="xl" variant="ghost" className="rounded-xl px-2.5 text-muted-foreground max-[374px]:order-last max-[374px]:-ml-2.5">
            <SearchIcon data-icon="inline-start" className="size-[18px]" strokeWidth={1.8} />
            {t("baskets.finder.trigger")}
          </Button>
        </DialogTrigger>
      )}
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // On a touch screen the keyboard would cover the list before anything was read.
          const typing = window.matchMedia("(pointer: fine)").matches;
          (typing ? search.current : (e.currentTarget as HTMLElement | null))?.focus();
        }}
        onEscapeKeyDown={(e) => {
          if (!asset) return;
          e.preventDefault();
          back();
        }}
        className="flex h-[88dvh] w-[92vw] max-w-[1600px] flex-col gap-0 overflow-hidden rounded-[20px] p-0 sm:max-w-[1600px] max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none"
      >
        <FinderHead finder={finder} searchRef={search} listRef={list} />
        <FinderBody finder={finder} listRef={list} onBack={back} {...(add && { add })} />
      </DialogContent>
    </Dialog>
  );
}

function FinderHead({
  finder,
  searchRef,
  listRef,
}: {
  finder: Finder;
  searchRef: RefObject<HTMLInputElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const { search } = finder.view;
  return (
    <header className="shrink-0 px-4 pt-3 pb-3 sm:px-6 sm:pt-4">
      <div className="flex items-center justify-between gap-3">
        <DialogTitle className="text-xl font-semibold">{t("baskets.finder.title")}</DialogTitle>
        <DialogClose asChild>
          <CloseButton className="-mr-2" />
        </DialogClose>
      </div>
      <div className="mt-3 flex flex-col gap-x-6 gap-y-2.5 sm:flex-row sm:items-center">
        <InputGroup size="lg" className="sm:flex-1">
          <InputGroupAddon className="pl-3">
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchRef}
            value={search}
            onChange={(e) => finder.browse({ search: e.target.value })}
            onKeyDown={(e) => e.key === "ArrowDown" && walkRows(e, listRef.current)}
            aria-label={t("baskets.finder.searchLabel")}
            placeholder={t("baskets.finder.search")}
            enterKeyHint="search"
            maxLength={100}
            autoComplete="off"
            spellCheck={false}
          />
          {search !== "" && (
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                size="icon-xs"
                aria-label={t("baskets.finder.clearSearch")}
                onClick={() => {
                  finder.browse({ search: "" });
                  searchRef.current?.focus();
                }}
              >
                <XIcon />
              </InputGroupButton>
            </InputGroupAddon>
          )}
        </InputGroup>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="finder-amount" className="text-sm whitespace-nowrap text-muted-foreground">
            {t("baskets.finder.amount")}
          </label>
          <InputGroup size="lg" className="w-40">
            <InputGroupAddon className="pl-3">
              <InputGroupText>$</InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id="finder-amount"
              inputMode="decimal"
              autoComplete="off"
              value={finder.amountText}
              onChange={(e) => finder.setAmount(e.target.value)}
              aria-invalid={finder.amountWrong || undefined}
              aria-describedby={finder.amountWrong ? "finder-amount-wrong" : undefined}
              title={finder.amountWrong ? t("baskets.finder.amountWrong") : undefined}
              className="tabular-nums"
            />
            <InputGroupAddon align="inline-end" className="pr-3">
              <InputGroupText className="text-xs">USD</InputGroupText>
            </InputGroupAddon>
          </InputGroup>
          {finder.amountWrong && (
            <span id="finder-amount-wrong" role="alert" className="sr-only">
              {t("baskets.finder.amountWrong")}
            </span>
          )}
        </div>
      </div>
    </header>
  );
}

function FinderBody({ finder, listRef, onBack, add }: { finder: Finder; listRef: RefObject<HTMLDivElement | null>; onBack: () => void; add?: FinderAdd }) {
  const t = useT();
  const roomy = useMediaQuery("(min-width: 1024px)");
  const phone = useMediaQuery("(max-width: 639px)");
  // On a tablet the categories fold away beside the list; on a phone they drop from its title.
  const [unfolded, setUnfolded] = useState(false);
  const [dropped, setDropped] = useState(false);
  const { kind, theme, asset, filters, sort } = finder.view;
  const first = finder.list.data?.pages[0];
  const total = first?.total;
  // The themes and the choices of a category stay while its list is read again.
  const [themes, setThemes] = useState<Partial<Record<AssetKind, AssetTheme[]>>>({});
  const served = first?.themes.map((x) => x.theme);
  if (first?.kind && served && served.join() !== themes[first.kind]?.join()) setThemes({ ...themes, [first.kind]: served });

  const title = kind && theme ? t(`baskets.finder.themes.${theme}`) : t(`baskets.finder.kinds.${kind ?? "all"}`);
  const nav = (className: string) => (
    <FinderNav
      className={className}
      kind={kind}
      theme={theme}
      themes={(kind && themes[kind]) ?? []}
      onPick={(k, x) => {
        finder.browse({ kind: k, theme: x });
        // A kind with themes of its own may be only the first half of the choice.
        if (x !== null || k === kind || k === null || k === "crypto" || k === "stock") setDropped(false);
      }}
    />
  );
  const heading = <h2 className="min-w-0 truncate text-lg font-semibold">{title}</h2>;
  const pick = (row: AssetCatalogRow) => finder.change({ asset: row });

  return (
    <div className="flex min-h-0 flex-1 border-t border-border/70">
      {(roomy || (unfolded && !phone)) && <div className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-border/70 p-3">{nav("")}</div>}
      <div className="@container relative flex min-w-0 flex-1 flex-col overflow-hidden px-1 pt-3 sm:px-3">
        <div inert={asset !== null} className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-3 px-3 pb-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {phone ? (
                <Popover open={dropped} onOpenChange={setDropped}>
                  <PopoverTrigger asChild>
                    <Button variant="ghost" size="lg" className="-ml-3 min-w-0 px-3" aria-label={`${t("baskets.finder.kind")}: ${title}`}>
                      {heading}
                      <ChevronDownIcon data-icon="inline-end" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="max-h-(--radix-popover-content-available-height) w-64 overflow-y-auto p-2">
                    {nav("")}
                  </PopoverContent>
                </Popover>
              ) : (
                <>
                  {!roomy && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="-ml-2"
                      aria-label={t("baskets.finder.categories")}
                      aria-expanded={unfolded}
                      onClick={() => setUnfolded((x) => !x)}
                    >
                      <PanelLeftIcon />
                    </Button>
                  )}
                  {heading}
                </>
              )}
              {total !== undefined && (
                <span role="status" className="shrink-0 text-sm text-muted-foreground tabular-nums max-sm:sr-only">
                  {t.plural("baskets.finder.found", total)}
                </span>
              )}
            </div>
            <FinderFilterPanel
              filters={filters}
              sort={sort}
              facets={first?.chains && first.issuers ? { chains: first.chains, issuers: first.issuers } : undefined}
              total={total}
              onFilters={(f) => finder.browse({ filters: f })}
              onSort={(s) => finder.browse({ sort: s })}
            />
          </div>
          {theme === "leveraged" && <p className="shrink-0 px-3 pb-2 text-sm text-muted-foreground">{t("baskets.finder.leveragedNote")}</p>}
          <div className="shrink-0 px-3 pb-2 empty:hidden">
            <OldSources {...(kind && { kind })} />
          </div>
          <FinderList finder={finder} label={title} listRef={listRef} onPick={pick} />
        </div>
        {asset && <FinderDetails key={asset.id} asset={asset} buyUsd={finder.buyUsd} onBack={onBack} {...(add && { add })} />}
      </div>
    </div>
  );
}
