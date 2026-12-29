import { useId, type KeyboardEvent, type ReactNode } from "react";
import { CheckIcon, ChevronRightIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, NATIVE, TRUSTED_RANK_MAX, type ChainKey, type Token } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import type { LiquidityView, LookupState, useLiquidityLookup } from "@/hooks/use-liquidity";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { issuerName } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { CopyButton } from "./copy-button";
import { ChainLabel } from "./chain-icon";
import { LiquidityBadge } from "./liquidity-badge";
import { chipLabel, lookupChipModel } from "./liquidity-chip-model";
import type { DetailsOpener } from "./liquidity-details";
import { riskTexts, tokenRisks } from "./risk-notes";
import { contractNotes, useNoteLabel } from "./status-badges";
import { TokenIcon } from "./token-icon";
import { tokenIssuer, tokenRefKey, type PickerEntry, type PickerOption } from "./token-picker-model";

/** Icon, what the token is, its liquidity, and the way in: the text gets all the width the badge leaves. */
const PICKER_COLUMNS = "grid-cols-[2rem_minmax(0,1fr)_max-content_1rem]";
/** The same after a checkbox: a row that is ticked leads nowhere. */
const PICKER_MULTI_COLUMNS = "grid-cols-[1rem_2rem_minmax(0,1fr)_max-content]";

export interface RowState {
  id: string;
  active: boolean;
  multi: boolean;
  picked: boolean;
  taken: boolean;
  disabled: boolean;
  onPick: () => void;
}

/** The columns' names, over the list while it scrolls. */
export function PickerHead({ multi }: { multi: boolean }) {
  const t = useT();
  return (
    <div
      aria-hidden="true"
      className={cn(
        "sticky top-0 z-10 grid items-center gap-x-2.5 border-b bg-popover px-4 py-2 text-xs text-muted-foreground sm:px-6",
        multi ? PICKER_MULTI_COLUMNS : PICKER_COLUMNS,
      )}
    >
      <span className={multi ? "col-span-3" : "col-span-2"}>{t("pickers.dialog.colToken")}</span>
      <span>{t("pickers.dialog.colLiquidity")}</span>
    </div>
  );
}

const BADGE = "[data-liquidity-of]";

/** On a row's liquidity badge the arrows go to the next badge, so a list is compared without a trip back to the search. */
export function stepBadge(e: KeyboardEvent<HTMLElement>, onRow: (rowId: string) => void) {
  const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
  if (step === 0 || !(e.target instanceof HTMLElement) || !e.target.matches(BADGE)) return;
  e.preventDefault();
  const badges = [...e.currentTarget.querySelectorAll<HTMLElement>(BADGE)];
  const next = badges[badges.indexOf(e.target) + step];
  const rowId = next?.getAttribute("data-liquidity-of");
  if (!next || !rowId) return;
  onRow(rowId);
  next.focus();
}

/** What every row of one list shares. */
interface ListProps {
  basket: boolean;
  deposits: boolean;
  chain: ChainKey;
  ranked: boolean;
  /** The list holds several networks, so each row names its own. */
  network: boolean;
  rowProps: (o: PickerOption) => RowState;
  liquidity: ReturnType<typeof useLiquidityLookup>;
  details: DetailsOpener;
}

export function Entries({ entries, ...list }: ListProps & { entries: readonly PickerEntry[] }) {
  const { chain, ranked, network, rowProps, liquidity, details } = list;
  const t = useT();
  const id = useId();
  return entries.map((e) => {
    if (e.kind === "native") {
      const own = e.native.address === NATIVE;
      return (
        <Row
          key={e.key}
          basket={list.basket}
          {...rowProps({ key: e.key, address: e.native.address, symbol: e.native.coin, chain })}
          chain={chain}
          network={network}
          symbol={e.native.coin}
          name={own ? t("pickers.nativeCoin") : t("pickers.dialog.heldAs", { wrapped: e.native.symbol, coin: e.native.coin })}
          token={own ? null : e.token}
          ranked={ranked}
          liquidity={own || !e.token ? undefined : liquidity(chain, e.token.address)}
          details={details}
          icon={<TokenIcon chain={chain} asset={NATIVE} symbol={e.native.coin} size="lg" />}
        />
      );
    }
    if (e.kind === "token") return <TokenRow key={e.key} token={e.token} {...list} />;
    const head = `${id}-${e.key}`;
    return (
      <div key={e.key} role="group" aria-labelledby={head} className="flex flex-col">
        <div id={head} className="px-4 pt-2 pb-0.5 text-xs font-medium text-muted-foreground sm:px-6">
          {e.company ? t("pickers.dialog.stockGroup", { name: e.company, ticker: e.ticker }) : e.ticker} &middot;{" "}
          {t.plural("pickers.dialog.issuers", e.tokens.length)}
        </div>
        {e.tokens.map((token) => (
          <TokenRow key={tokenRefKey(token)} token={token} named={Boolean(e.company)} {...list} />
        ))}
      </div>
    );
  });
}

/** `named`: the heading above already says whose share it is, so the row says only what differs, the issuer. */
function TokenRow({ token, named = false, ranked, network, rowProps, liquidity, details, deposits, basket }: ListProps & { token: Token; named?: boolean }) {
  const issuer = issuerName(tokenIssuer(token));
  const state = rowProps({ key: token.address, address: token.address, symbol: token.symbol, chain: token.chain });
  if (deposits) return <DepositRow token={token} issuer={issuer} state={state} ranked={ranked} />;
  return (
    <Row
      {...state}
      basket={basket}
      chain={token.chain}
      network={network}
      symbol={token.symbol}
      name={named && issuer ? null : token.name}
      issuer={issuer}
      token={token}
      ranked={ranked}
      liquidity={liquidity(token.chain, token.address)}
      details={details}
      icon={<TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="lg" />}
    />
  );
}

/** On the deposit network the contract identifies what can be spent. Its address can be copied without picking the token. */
function DepositRow({ token, issuer, state, ranked }: { token: Token; issuer: string | null; state: RowState; ranked: boolean }) {
  const t = useT();
  const { id, active, picked, onPick } = state;
  return (
    <div
      role="presentation"
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center border-b border-border/60 px-4 sm:px-6",
        picked ? "bg-primary/10 hover:bg-primary/15" : "hover:bg-foreground/5",
        active && "bg-foreground/8",
      )}
    >
      <div
        id={id}
        role="option"
        aria-selected={picked}
        onClick={onPick}
        className="col-span-full row-start-1 -mx-4 grid min-h-16 cursor-pointer grid-cols-[1.25rem_2rem_minmax(0,1fr)] items-center gap-2.5 px-4 py-2 pr-36 select-none sm:-mx-6 sm:pl-6 sm:pr-40"
      >
        <span
          aria-hidden="true"
          className={cn(
            "grid size-5 place-items-center rounded-md border border-muted-foreground/70",
            picked && "border-primary bg-primary text-primary-foreground",
          )}
        >
          {picked && <CheckIcon className="size-4" />}
        </span>
        <TokenIcon chain={token.chain} asset={token.address} symbol={token.symbol} size="lg" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="max-w-full truncate font-semibold">{token.symbol}</span>
            <RiskMarks token={token} ranked={ranked} />
          </span>
          <Subtitle issuer={issuer} name={token.name} chain={null} />
          <span className="sr-only">{token.address}</span>
        </span>
      </div>
      <span className="relative col-start-2 row-start-1 flex items-center gap-1 text-muted-foreground">
        <span className="font-mono text-xs" title={token.address}>
          {shortMiddle(token.address, 6, 4)}
        </span>
        <CopyButton value={token.address} label={`${t("explorer.copyToken")} · ${token.symbol}`} tabIndex={active ? 0 : -1} className="size-8" />
      </span>
    </div>
  );
}

/**
 * The warnings that change a decision, as quiet marks next to the symbol: a halted stock, a token outside the top N,
 * thin liquidity, and the contract notes (summed up in one mark, spelled out for screen readers and on hover).
 */
function RiskMarks({ token, ranked }: { token: Token; ranked: boolean }) {
  const t = useT();
  const noteLabel = useNoteLabel();
  const { halted, unlisted, unranked, thin } = tokenRisks(token, ranked);
  const quiet = riskTexts({ halted: false, unlisted: false, unranked: false, thin }, contractNotes(token.risk).map(noteLabel), t);
  return (
    <>
      {halted && (
        <Badge variant="danger" className="h-4 px-1 text-[10px]">
          {t("status.halted")}
        </Badge>
      )}
      {unlisted && (
        <Badge variant="warning" className="h-4 px-1 text-[10px]">
          {t("status.unlisted")}
        </Badge>
      )}
      {unranked && (
        <Badge variant="warning" className="h-4 px-1 text-[10px]">
          {t("pickers.notTop", { n: TRUSTED_RANK_MAX })}
        </Badge>
      )}
      {quiet.length > 0 && (
        <span className={cn("inline-flex", thin ? "text-warning" : "text-muted-foreground")} title={quiet.join(" · ")}>
          <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{quiet.join(". ")}</span>
        </span>
      )}
    </>
  );
}

function rowLayout(basket: boolean, multi: boolean, picked: boolean) {
  return cn(
    "grid shrink-0 items-center gap-x-2.5 border-b border-border/70 px-4 text-sm has-[[role=option]:hover]:bg-muted/50 has-data-active:bg-muted sm:px-6",
    multi ? PICKER_MULTI_COLUMNS : PICKER_COLUMNS,
    basket && (multi ? "grid-cols-[1rem_2rem_minmax(0,1fr)_max-content_max-content]" : "grid-cols-[2rem_minmax(0,1fr)_max-content_max-content]"),
    basket && "gap-x-2 border-border/50 hover:bg-foreground/5",
    basket && picked && "bg-primary/10",
  );
}

function contractOf(basket: boolean, token: Token | null) {
  return basket && token && token.address !== NATIVE ? token.address : null;
}

/**
 * One row a person can pick: every token can be picked, risk is the owner's call, so warnings are shown, never enforced.
 *
 * Two controls side by side, never one in the other: the option covers the whole row, and the liquidity badge lies over the column
 * kept for it. Only the row the keyboard is on has its badge in the tab order.
 */
function Row({
  basket,
  id,
  active,
  multi,
  picked,
  taken,
  disabled,
  onPick,
  chain,
  network,
  symbol,
  name,
  issuer = null,
  icon,
  token,
  ranked,
  liquidity,
  details,
}: RowState & {
  basket: boolean;
  chain: ChainKey;
  network: boolean;
  symbol: string;
  name: string | null;
  issuer?: string | null;
  icon: ReactNode;
  token: Token | null;
  ranked: boolean;
  liquidity: { profile: LiquidityView | undefined; state: LookupState } | undefined;
  details: DetailsOpener;
}) {
  const t = useT();
  const badge = token && !taken ? { token, ...(liquidity ?? { profile: undefined, state: "loading" as const }) } : null;
  const column = multi ? "col-start-4" : "col-start-3";
  const contract = contractOf(basket, token);
  return (
    <div role="presentation" className={rowLayout(basket, multi, picked)}>
      <div
        id={id}
        role="option"
        aria-selected={picked}
        aria-disabled={disabled || undefined}
        data-active={active || undefined}
        onClick={() => !disabled && onPick()}
        className={cn(
          "col-span-full row-start-1 -mx-4 grid min-h-16 cursor-pointer grid-cols-subgrid items-center px-4 py-2.5 select-none sm:-mx-6 sm:min-h-14 sm:px-6 sm:py-2",
          basket && "sm:min-h-16",
          disabled && !picked && "cursor-default opacity-55",
        )}
      >
        {multi && <Tick on={picked || taken} />}
        {icon}
        <span className="@container flex min-w-0 flex-col gap-0.5 leading-tight">
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="max-w-full truncate font-semibold">{symbol}</span>
            {token && <RiskMarks token={token} ranked={!CHAINS[chain].testnet && ranked} />}
          </span>
          <Subtitle issuer={issuer} name={name} chain={network ? chain : null} />
          {contract && (
            <span title={contract} className="truncate font-mono text-xs text-muted-foreground sm:hidden">
              {shortMiddle(contract, 5, 4)}
            </span>
          )}
          {badge && badge.state !== "loading" && (
            <span className="sr-only">{t("liquidity.aria", { label: chipLabel(lookupChipModel(badge.profile, badge.state), t) })}</span>
          )}
        </span>
        {taken && <span className={cn("text-xs text-muted-foreground", column)}>{t("pickers.dialog.inBasket")}</span>}
        {!multi &&
          !basket &&
          (picked ? (
            <CheckIcon className="col-start-4 size-4 text-primary" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="col-start-4 size-4 text-muted-foreground" aria-hidden="true" />
          ))}
      </div>
      {contract && (
        <span className={cn("relative row-start-1 flex items-center gap-1 text-muted-foreground", multi ? "col-start-5" : "col-start-4")}>
          <span title={contract} className="hidden font-mono text-xs sm:inline">
            {shortMiddle(contract, 6, 4)}
          </span>
          <CopyButton value={contract} label={`${t("explorer.copyToken")} · ${symbol}`} tabIndex={active ? 0 : -1} className="size-8" />
        </span>
      )}
      {badge && (
        <LiquidityBadge
          symbol={symbol}
          profile={badge.profile}
          state={badge.state}
          data-liquidity-of={id}
          tabIndex={active ? 0 : -1}
          aria-expanded={details.isOpen(badge.token)}
          onClick={(e) => details.open(badge.token, e.currentTarget)}
          className={cn("z-[1] row-start-1 justify-self-end", column, basket && "bg-transparent dark:bg-transparent")}
        />
      )}
    </div>
  );
}

function Tick({ on }: { on: boolean }) {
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

/** "xStocks · Solana": the issuer, the name when no heading says it, the network when the list holds several. Only the name is cut. */
function Subtitle({ issuer, name, chain }: { issuer: string | null; name: string | null; chain: ChainKey | null }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      {issuer && <span className="shrink-0">{issuer}</span>}
      {issuer && name && <span aria-hidden="true">·</span>}
      {name && <span className="truncate">{name}</span>}
      {chain && (issuer || name) && <span aria-hidden="true">·</span>}
      {/* Beside a name in a narrow row the network is its mark, as in the filter above, and its name for a screen reader. */}
      {chain && <ChainLabel chain={chain} short size={12} className={cn("shrink-0 gap-1", name && "@max-[11.5rem]:[&>span:last-child]:sr-only")} />}
    </span>
  );
}
