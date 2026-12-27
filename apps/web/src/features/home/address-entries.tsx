import { Fragment } from "react";
import { Link } from "react-router";
import { FuelIcon } from "lucide-react";
import { CHAINS, type Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { WalletAddress } from "@/features/strategies/address-bits";
import { depositGroups } from "@/features/strategies/lane-model";
import { laneAssets, takenAt } from "@/features/wallets/address-takes";
import { chainShortName } from "@/features/wallets/chain-names";
import { useWalletGas } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AddressRowData } from "./address-rows";
import { GAS_TONE, GasLine, gasLevel } from "./gas-line";

/** Chain logos shown on a closed entry before the rest are counted. */
const LOGOS = 3;

/**
 * The logo column is as wide as the widest group listed, so every name starts on one edge: a single logo (22 px), two or three
 * overlapping (40, 58) or three and a "+N" (80).
 */
export function logoColumn(rows: readonly AddressRowData[]): number {
  const most = Math.max(1, ...rows.map((r) => (r.kind === "lanes" ? r.wallets.length : 1)));
  return most > LOGOS ? 80 : 22 + (most - 1) * 18;
}

/** Name and address side by side once the block is wide enough; the address target then reaches up and the gas one down, into this padding. */
const ENTRY = "gap-x-3 gap-y-1 py-3.5 @md:pointer-coarse:py-6";
const NAME = "min-w-0 text-[15px] leading-[22px] font-semibold text-foreground wrap-anywhere";
const UNDER = "min-w-0 text-[13px] leading-[18px] text-muted-foreground";

export function AddressRow({ row }: { row: Extract<AddressRowData, { kind: "wallet" }> }) {
  const t = useT();
  const { wallet, strategies } = row;
  const alone = strategies.length === 1 ? strategies[0] : undefined;
  const name = alone?.name ?? wallet.label;
  // An address nothing uses is a choice, not a fault (the owner may not want to invest on that network): it gets a
  // muted line and no gas warning. Gas only matters where a running strategy spends it.
  const idle = strategies.length === 0 ? "none" : !strategies.some((s) => s.enabled) ? "paused" : null;
  return (
    <li className={cn("grid grid-cols-[var(--logo)_minmax(0,1fr)_auto] px-4 @md:px-5", ENTRY, idle && "bg-muted/30", "hover:bg-muted/50")}>
      <ChainIcon chain={wallet.chain} size={22} className="col-start-1 row-span-2 row-start-1 self-center justify-self-center" />
      <p className={cn(NAME, "col-span-2 col-start-2 @md:col-span-1")}>{name}</p>
      <p className={cn(UNDER, "col-span-2 col-start-2 @md:col-span-1")}>
        {chainShortName(wallet.chain)}
        {idle && (
          <>
            {" · "}
            {t(idle === "none" ? "home.addresses.unassigned" : "home.addresses.paused")}
          </>
        )}
        {idle === "none" && (
          <>
            {" · "}
            <Link
              to={`/strategies?new=1&wallet=${encodeURIComponent(wallet.id)}`}
              className="relative rounded-sm font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-[13px]"
            >
              {t("home.addresses.createStrategy")}
            </Link>
          </>
        )}
        {!idle && strategies.length > 1 && <> · {t.plural("home.addresses.shared", strategies.length)}</>}
      </p>
      {/* A narrow block puts the gas and the address on a line of their own; a wide one places each in the right column. */}
      <div className="col-span-2 col-start-2 flex min-w-0 flex-row-reverse flex-wrap items-center justify-between gap-x-2 gap-y-1 @md:contents">
        <span className="flex min-w-0 @md:col-start-3 @md:row-start-1 @md:justify-self-end">
          <WalletAddress
            wallet={wallet}
            name={name}
            assets={takenAt(wallet, strategies).assets}
            note={idle ? t(idle === "none" ? "home.addresses.unusedNote" : "home.addresses.pausedNote") : undefined}
            quiet
          />
        </span>
        {!idle && (
          <span className="flex min-w-0 @md:col-start-3 @md:row-start-2 @md:justify-self-end">
            <GasLine wallet={wallet} />
          </span>
        )}
      </div>
    </li>
  );
}

/** The chain short of its fee coin, marked on the closed entry: buys there wait for it. */
function LowGasMark({ wallet }: { wallet: Wallet }) {
  const t = useT();
  const gas = useWalletGas(wallet.id, wallet.hasKey);
  const level = gas.data ? gasLevel(gas.data) : "ok";
  if (level === "ok") return null;
  const chain = chainShortName(wallet.chain);
  return (
    <span data-slot="low-gas-mark" className={cn("inline-flex items-center gap-1 text-xs whitespace-nowrap", GAS_TONE[level])}>
      <FuelIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span aria-hidden="true">{chain}</span>
      <span className="sr-only">{t("home.addresses.lowGasOn", { chain, symbol: CHAINS[wallet.chain].nativeSymbol })}</span>
    </span>
  );
}

/** A strategy on several chains: one entry that opens to its addresses, so no name is listed three times. */
export function LaneRow({ row }: { row: Extract<AddressRowData, { kind: "lanes" }> }) {
  const t = useT();
  const { strategy, wallets } = row;
  const groups = depositGroups(strategy.lanes).flatMap((group) => {
    const mine = group.lanes.flatMap((l) => wallets.find((w) => w.id === l.walletId) ?? []);
    return mine[0] ? [{ address: group.address, first: mine[0], mine }] : [];
  });
  const rest = wallets.length - LOGOS;
  return (
    <li className={cn("min-w-0", !strategy.enabled && "bg-muted/30")}>
      <ExpandableDetails
        className="motion-safe:[&::details-content]:[transition-duration:180ms]! motion-reduce:[&::details-content]:[transition:none]!"
        summaryClassName="gap-3 rounded-none px-4 hover:bg-muted/50 focus-visible:ring-inset @md:px-5"
        contentClassName="pt-0"
        summary={
          <span className={cn("grid grid-cols-[var(--logo)_minmax(0,1fr)] items-center", ENTRY)}>
            <span className="col-start-1 row-span-2 row-start-1 flex items-center justify-center -space-x-1" aria-hidden="true">
              {/* Logos of different shapes run into one another where they overlap: each stands on a disc of the card's colour. */}
              {wallets.slice(0, LOGOS).map((w) => (
                <span key={w.id} className="grid size-[22px] shrink-0 place-items-center rounded-full bg-card ring-1 ring-border">
                  <ChainIcon chain={w.chain} size={14} />
                </span>
              ))}
              {rest > 0 && <span className="pl-2 text-xs text-muted-foreground">+{rest}</span>}
            </span>
            <span className={NAME}>{strategy.name}</span>
            <span className={cn(UNDER, "flex flex-wrap items-center gap-x-2")}>
              <span>
                {t.plural("home.addresses.networks", wallets.length)} · {t.plural("home.addresses.count", groups.length)}
                {!strategy.enabled && <> · {t("home.addresses.paused")}</>}
              </span>
              <span className="sr-only">{wallets.map((w) => chainShortName(w.chain)).join(", ")}</span>
              {strategy.enabled && wallets.map((w) => <LowGasMark key={w.id} wallet={w} />)}
            </span>
          </span>
        }
      >
        <ul className="flex flex-col pr-4 pb-2.5 pl-[calc(var(--logo)+1.75rem)] @md:pr-5 @md:pl-[calc(var(--logo)+2rem)]">
          {groups.map(({ address, first, mine }) => {
            const label = mine.map((w) => chainShortName(w.chain)).join(" + ");
            return (
              <li key={address} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1.5 @md:pointer-coarse:py-6">
                <p className="min-w-0 text-[13px] leading-[22px] text-foreground">{label}</p>
                <span className="ml-auto flex min-w-0">
                  <WalletAddress
                    wallet={first}
                    name={`${strategy.name} · ${label}`}
                    title={strategy.name}
                    chains={[first.chain, ...mine.slice(1).map((w) => w.chain)]}
                    wallets={mine.map((w) => w.id)}
                    assets={laneAssets(strategy, first.chain)}
                    quiet
                  />
                </span>
                <div className="flex w-full min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  {mine.map((w, i) => (
                    <Fragment key={w.id}>
                      {i > 0 && w.hasKey && <span aria-hidden="true">·</span>}
                      <GasLine wallet={w} symbol />
                    </Fragment>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </ExpandableDetails>
    </li>
  );
}
