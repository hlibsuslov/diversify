import type { ReactNode } from "react";
import { CHAINS, formatUnits, NATIVE, type Balance, type Wallet, type WithdrawEstimate } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { TokenIcon } from "@/components/common/token-icon";
import { Badge } from "@/components/ui/badge";
import { formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Destination } from "./send-recipient";
import { feeText, receivedOf, remainingAfter, type Planned } from "./send-model";

export interface ReviewFacts {
  wallet: Wallet;
  dest: Destination;
  plan: Planned[];
  balances: Balance[];
  estimateOf: (asset: string) => WithdrawEstimate | undefined;
}

/** What the plan comes to: what arrives, the fees, and what stays on the wallet. Shared by the Review and Confirm steps. */
export function reviewNumbers({ wallet, plan, balances, estimateOf }: ReviewFacts) {
  const chain = CHAINS[wallet.chain];
  const nativeEstimate = estimateOf(NATIVE);
  const received = (p: Planned) => receivedOf(p, nativeEstimate);
  const fees = plan.map((p) => estimateOf(p.asset));
  const fee = fees.every((f) => f !== undefined) ? fees.reduce((sum, f) => sum + BigInt(f!.fee), 0n) : null;
  const feeUsd = fees.every((f) => f?.feeUsd != null) ? fees.reduce((sum, f) => sum + (f?.feeUsd ?? 0), 0) : null;
  return {
    chain,
    received,
    clamped: plan.find((p) => received(p) !== p.amount),
    fee,
    feeUsd,
    remaining: remainingAfter(balances, plan, received, fee ?? 0n),
    solanaRent: wallet.chain === "solana" ? plan.filter((p) => p.asset !== NATIVE).length * 0.003 : 0,
  };
}

/** One fact of the review: the label above its value on a phone, beside it from `sm` up. */
function Row({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:grid sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-x-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0", className)}>{children}</dd>
    </div>
  );
}

/** Step "Review": everything the transfer does, in numbers, before the owner commits to it. */
export function SendReview(facts: ReviewFacts) {
  const t = useT();
  const { wallet, dest, plan } = facts;
  const { chain, received, clamped, fee, feeUsd, remaining, solanaRent } = reviewNumbers(facts);
  return (
    <div className="flex flex-col gap-4">
      <dl className="flex flex-col gap-3 text-sm">
        <Row label={t("wallets.transfer.from")} className="flex flex-col">
          <span className="font-medium">{wallet.label}</span>
          <span className="font-mono text-xs text-muted-foreground">{shortMiddle(wallet.address, 6, 6)}</span>
        </Row>
        <Row label={t("wallets.transfer.recipient")} className="flex flex-col">
          <span className="font-medium">
            {dest.label}
            {dest.own && <span className="text-xs font-normal text-muted-foreground"> · {t("wallets.transfer.yourWallet")}</span>}
            {dest.primary && (
              <Badge variant="success" className="ml-2 align-middle">
                {t("wallets.transfer.primaryTag")}
              </Badge>
            )}
          </span>
          <span className="font-mono text-xs break-all text-muted-foreground">{dest.address}</span>
        </Row>
        <Row label={t("wallets.transfer.network")} className="flex items-center gap-1.5">
          <ChainIcon chain={wallet.chain} size={14} />
          {chain.name}
        </Row>
        <Row label={t("wallets.transfer.received")}>
          <ul className="flex flex-col gap-1.5">
            {plan.map((p) => (
              <li key={p.asset} className="flex min-w-0 items-center gap-2">
                <TokenIcon chain={wallet.chain} asset={p.asset} symbol={p.symbol} size="sm" />
                <span className="min-w-0 flex-1 font-medium tabular-nums [overflow-wrap:anywhere]">
                  {formatUnits(received(p), p.decimals, 6)} {p.symbol}
                </span>
                {p.usd !== null && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatUsd(p.usd)}</span>}
              </li>
            ))}
          </ul>
        </Row>
        <Row label={t("wallets.transfer.networkFee")} className="tabular-nums">
          {fee === null ? (
            <span className="text-muted-foreground">{t("wallets.transfer.feeUnknown")}</span>
          ) : (
            <>
              {t("wallets.transfer.feeValue", { fee: feeText(fee, chain.nativeDecimals), symbol: chain.nativeSymbol })}
              {feeUsd !== null && <span className="text-xs text-muted-foreground"> · {formatUsd(feeUsd)}</span>}
            </>
          )}
        </Row>
        <Row label={t("wallets.transfer.transactions")} className="tabular-nums">
          {t.plural("wallets.transfer.transactionsCount", plan.length)}
        </Row>
        <Row label={t("wallets.transfer.remaining")}>
          {remaining.length === 0 ? (
            <span className="text-muted-foreground">{t("wallets.transfer.remainingNothing")}</span>
          ) : (
            <ul className="flex flex-col gap-1">
              {remaining.map(({ balance: b, amount }) => (
                <li key={b.asset} className="flex items-center gap-2 tabular-nums">
                  <TokenIcon chain={wallet.chain} asset={b.asset} symbol={b.symbol} size="xs" />
                  <span>
                    {b.asset === NATIVE ? "~" : ""}
                    {formatUnits(amount, b.decimals, 6)} {b.symbol}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Row>
      </dl>
      {clamped && (
        <p className="text-sm text-muted-foreground">
          {t("wallets.transfer.minusFee", { amount: formatUnits(received(clamped), clamped.decimals, 6), symbol: clamped.symbol })}
        </p>
      )}
      {solanaRent > 0 && !dest.own && <p className="text-sm text-muted-foreground">{t("wallets.transfer.rentNote", { sol: solanaRent.toFixed(3) })}</p>}
      <p className="text-sm text-muted-foreground">{t("wallets.transfer.reviewHint")}</p>
    </div>
  );
}
