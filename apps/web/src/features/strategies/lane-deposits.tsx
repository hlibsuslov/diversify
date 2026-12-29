import type { ReactNode } from "react";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { type Basket, type ChainKey, CHAINS, type LaneShare, type StrategyLane, type Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { play } from "@/components/common/mascot-stage";
import { chainShortName } from "@/features/wallets/chain-names";
import { AddressMascot } from "@/features/wallets/address-mascot";
import { QrCode } from "@/features/wallets/qr-code";
import { formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { depositGroups, groupLabel, sendPlan, type DepositGroup } from "./lane-model";
import { UsedBefore } from "@/features/wallets/wallet-card";
import { NetworkFees } from "./network-fees";
import { MoveText, SendShare, useSendAmount } from "./send-amounts";

interface Props {
  lanes: readonly StrategyLane[];
  wallets: readonly Wallet[];
  gasTopUp: boolean;
  /** How many tokens the strategy buys on each chain: on Solana each one needs a token account. */
  tokens: (chain: StrategyLane["chain"]) => number;
  forwarding: boolean;
  /** The basket's token weights per chain, its minimum deposit and the strategy's percent: what the owner sends where. */
  shares: readonly LaneShare[];
  minDepositUsd: number | null;
  percentBps: number;
  /** The strategy moves money between chains itself. */
  moves: boolean;
  /** Chains it only takes deposits on: what lands there is spent on the others. */
  depositOnly: readonly ChainKey[];
  basket: Basket | undefined;
}

function GroupCard({
  group,
  wallets,
  gasTopUp,
  tokens,
  forwarding,
  amounts,
  onward,
}: Pick<Props, "wallets" | "gasTopUp" | "tokens" | "forwarding"> & { group: DepositGroup; amounts: ReactNode; onward: ReactNode }) {
  const t = useT();
  const label = groupLabel(group);
  // One address on two chains is two wallets: a strategy that had both is named once.
  const before = [...new Map(group.lanes.flatMap((l) => wallets.find((w) => w.id === l.walletId)?.use?.before ?? []).map((b) => [b.id, b])).values()];
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-4 rounded-2xl border p-4 sm:p-5">
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-5">
        <div className="mx-auto w-36 max-w-full sm:mx-0">
          <QrCode value={group.address} label={t("strategies.deposit.qr", { chain: label })} className="ring-1 ring-foreground/10" />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <h4 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold">
            <span className="inline-flex -space-x-1.5" aria-hidden="true">
              {group.lanes.map((l) => (
                <ChainIcon key={l.chain} chain={l.chain} size={22} className="rounded-full ring-2 ring-card" />
              ))}
            </span>
            {amounts ?? label}
          </h4>
          <p data-private className="font-mono text-[13px] leading-relaxed wrap-anywhere select-all">
            {group.address}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <CopyTextButton value={group.address} size="lg" variant="default" className="flex-1 sm:flex-none" onCopied={() => play("nod")}>
              {t("explorer.copyAddress")}
            </CopyTextButton>
          </div>
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
            {t("strategies.deposit.sendOnly", { chain: label })}
          </p>
          {onward}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        {group.lanes.flatMap((lane) => {
          const wallet = wallets.find((w) => w.id === lane.walletId);
          return wallet
            ? [
                <NetworkFees
                  key={lane.chain}
                  wallet={wallet}
                  tokens={tokens(lane.chain)}
                  forwarding={forwarding}
                  topUp={gasTopUp}
                  showChain={group.lanes.length > 1}
                />,
              ]
            : [];
        })}
        {before.length > 0 && <UsedBefore before={before} />}
      </div>
    </section>
  );
}

/**
 * The deposit addresses of a strategy with lanes: one entry per address, labelled with every chain it takes ("Ethereum · BNB Smart
 * Chain"), each with its own QR code, copy button and fee status. A deposit of USDT or USDC on any of them is split over the lanes.
 */
export function LaneDeposits({ lanes, wallets, gasTopUp, tokens, forwarding, shares, minDepositUsd, percentBps, moves, depositOnly, basket }: Props) {
  const t = useT();
  const groups = depositGroups(lanes);
  const { usd, picker } = useSendAmount();
  const sends = !moves && shares.length > 1;
  const plan = sends ? sendPlan(shares, usd, minDepositUsd) : [];
  /** "Solana · send $3.50", one per chain the address takes. */
  const amounts = (group: DepositGroup) => {
    const mine = plan.filter((p) => group.lanes.some((l) => l.chain === p.chain));
    if (mine.length === 0) return null;
    return (
      <span className="flex min-w-0 flex-col tabular-nums">
        {mine.map((p) => (
          <span key={p.chain}>
            {t("strategies.send.card", { chain: CHAINS[p.chain].name, usd: formatUsd(p.usd) })}
            {p.every > 1 && (
              <span className="block text-xs font-normal text-muted-foreground">
                {t.plural("strategies.send.every", p.every, { min: formatUsd(minDepositUsd) })}
              </span>
            )}
          </span>
        ))}
      </span>
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 items-center gap-2.5">
        <AddressMascot wallets={lanes.map((l) => l.walletId)} className="-my-1 -ml-2 size-16" />
        {sends ? (
          <div className="flex min-w-0 flex-col gap-2.5">
            {picker}
            <h3 className="text-base font-semibold">{t("strategies.send.title")}</h3>
            <SendShare percentBps={percentBps} />
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-1.5">
            <h3 className="text-base font-semibold">{t("strategies.lanes.depositTitle")}</h3>
            {shares.length > 1 && (
              <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
                <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {t("strategies.send.one")}
              </p>
            )}
          </div>
        )}
      </div>
      {groups.map((group) => (
        <GroupCard
          key={`${CHAINS[group.lanes[0]!.chain].kind}:${group.address}`}
          group={group}
          wallets={wallets}
          gasTopUp={gasTopUp}
          tokens={tokens}
          forwarding={forwarding}
          amounts={amounts(group)}
          onward={group.lanes
            .filter((l) => depositOnly.includes(l.chain))
            .map((l) => (
              <p key={l.chain} className="flex items-start gap-1.5 text-sm text-muted-foreground tabular-nums">
                <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>
                  {group.lanes.length > 1 && <span className="font-medium text-foreground">{chainShortName(l.chain)}: </span>}
                  {!moves ? t("strategies.lanes.onwardOff") : basket && <MoveText basket={basket} landed={l.chain} />}
                </span>
              </p>
            ))}
        />
      ))}
    </div>
  );
}
