import { useId } from "react";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, type StrategyLane, type Wallet } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { QrCode } from "@/features/wallets/qr-code";
import { useT } from "@/lib/i18n";
import { depositGroups, groupLabel, type DepositGroup } from "./lane-model";
import { NetworkFees } from "./network-fees";

interface Props {
  lanes: readonly StrategyLane[];
  wallets: readonly Wallet[];
  gasTopUp: boolean;
  /** How many tokens the strategy buys on each chain: on Solana each one needs a token account. */
  tokens: (chain: StrategyLane["chain"]) => number;
  forwarding: boolean;
}

function GroupCard({ group, wallets, gasTopUp, tokens, forwarding }: Omit<Props, "lanes"> & { group: DepositGroup }) {
  const t = useT();
  const titleId = useId();
  const label = groupLabel(group);
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-4 rounded-2xl border p-4 sm:p-5">
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-5">
        <div className="mx-auto w-36 max-w-full sm:mx-0">
          <QrCode value={group.address} label={t("strategies.deposit.qr", { chain: label })} className="ring-1 ring-foreground/10" />
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <h4 id={titleId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold">
            <span className="inline-flex -space-x-1.5" aria-hidden="true">
              {group.lanes.map((l) => (
                <ChainIcon key={l.chain} chain={l.chain} size={22} className="rounded-full ring-2 ring-card" />
              ))}
            </span>
            {label}
          </h4>
          <p data-private className="font-mono text-[13px] leading-relaxed wrap-anywhere select-all">
            {group.address}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <CopyTextButton value={group.address} size="lg" variant="default" className="flex-1 sm:flex-none">
              {t("explorer.copyAddress")}
            </CopyTextButton>
          </div>
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0 text-warning" aria-hidden="true" />
            {t("strategies.deposit.sendOnly", { chain: label })}
          </p>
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
      </div>
    </section>
  );
}

/**
 * The deposit addresses of a strategy with lanes: one entry per address, labelled with every chain it takes ("Ethereum · BNB Smart
 * Chain"), each with its own QR code, copy button and fee status. A deposit of USDT or USDC on any of them is split over the lanes.
 */
export function LaneDeposits({ lanes, wallets, gasTopUp, tokens, forwarding }: Props) {
  const t = useT();
  const groups = depositGroups(lanes);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-base font-semibold">{t("strategies.lanes.depositTitle")}</h3>
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {t("strategies.lanes.splitNote")}
        </p>
      </div>
      {groups.map((group) => (
        <GroupCard
          key={`${CHAINS[group.lanes[0]!.chain].kind}:${group.address}`}
          group={group}
          wallets={wallets}
          gasTopUp={gasTopUp}
          tokens={tokens}
          forwarding={forwarding}
        />
      ))}
    </div>
  );
}
