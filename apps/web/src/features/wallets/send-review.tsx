import type { FormEvent, ReactNode } from "react";
import { ArrowLeftIcon, ArrowUpFromLineIcon, ShieldAlertIcon } from "lucide-react";
import { Notice } from "@/components/common/notice";
import { CHAINS, formatUnits, NATIVE, type Balance, type Wallet, type WithdrawEstimate } from "@diversify/shared";
import { DestinationAvatar } from "@/components/common/destination-avatar";
import { AddressBlock } from "@/components/common/address-block";
import { ChainIcon } from "@/components/common/chain-icon";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { HoldToConfirm } from "@/components/common/hold-to-confirm";
import { ModeIndicator } from "@/components/common/mode-indicator";
import { TokenIcon } from "@/components/common/token-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatFeeUsd, formatUsd, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Destination, NewAddress } from "./send-recipient";
import { feeText, receivedOf, remainingAfter, type Planned } from "./send-model";

export interface ReviewFacts {
  wallet: Wallet;
  dest: Destination;
  plan: Planned[];
  balances: Balance[];
  estimateOf: (asset: string) => WithdrawEstimate | undefined;
}

/** What the plan comes to: what arrives, the fees, and what stays on the wallet. */
export function reviewNumbers({ wallet, plan, balances, estimateOf }: ReviewFacts) {
  const chain = CHAINS[wallet.chain];
  const nativeEstimate = estimateOf(NATIVE);
  const received = (p: Planned) => receivedOf(p, nativeEstimate);
  const fees = plan.map((p) => estimateOf(p.asset));
  const fee = fees.every((f) => f !== undefined) ? fees.reduce((sum, f) => sum + BigInt(f?.fee ?? "0"), 0n) : null;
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

/** Everything the confirmation is about, as one string: a change of any of it drops a hold in progress. */
export function reviewKey(facts: ReviewFacts): string {
  const { received, fee } = reviewNumbers(facts);
  return [facts.wallet.id, facts.dest.address, fee?.toString() ?? "?", ...facts.plan.map((p) => `${p.asset}:${received(p)}`)].join("|");
}

/** One line of the summary: the label on the left, the value on the right (stacked under it on a narrow phone). */
function Line({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="flex flex-col gap-1 px-4 py-3 min-[400px]:flex-row min-[400px]:items-start min-[400px]:justify-between min-[400px]:gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 min-[400px]:text-right", className)}>{children}</dd>
    </div>
  );
}

interface Props {
  facts: ReviewFacts;
  /** Symbols the recipient's strategies don't buy with: said, never blocked. */
  notBought: string[];
  live: boolean;
  newAddress: NewAddress;
  /** Per asset, the part of the plan that is strategies' money (ADR 0006): taken only after the owner's explicit choice. */
  committed: Planned[];
  takeCommitted: boolean;
  onTakeCommitted: () => void;
  onPassword: (password: string) => void;
  error: string | null;
  /** The hold is done and the transfer is being queued: "Signing…". */
  pending: boolean;
  /** The fee is still being estimated: nothing can be confirmed before the numbers are final. */
  checking: boolean;
  onBack: () => void;
  onChangeRecipient: () => void;
  onConfirm: () => void;
}

function NotBought({ symbols }: { symbols: string[] }) {
  const t = useT();
  return symbols.length > 0 ? <Notice tone="warning" title={t("wallets.transfer.notBought", { symbols: symbols.join(", ") })} /> : null;
}

/**
 * Step "Review": the transfer as a financial confirmation. The amount first and largest, then from, to (the whole address, its ends
 * emphasised), the network and the fee in one block, LIVE or PAPER beside the title, the master password for a new address, and the
 * hold-to-send button. The rest (transactions, what stays on the wallet) on request.
 */
export function SendReview({
  facts,
  notBought,
  live,
  newAddress,
  committed,
  takeCommitted,
  onTakeCommitted,
  onPassword,
  error,
  pending,
  checking,
  onBack,
  onChangeRecipient,
  onConfirm,
}: Props) {
  const t = useT();
  const { wallet, dest, plan } = facts;
  const { chain, received, clamped, fee, feeUsd, remaining, solanaRent } = reviewNumbers(facts);
  const takesCommitted = committed.length > 0;
  const needsPassword = dest.isNew === true || (takesCommitted && takeCommitted);
  const single = plan.length === 1 ? plan[0] : undefined;
  const totalUsd = plan.every((p) => p.usd !== null) ? plan.reduce((n, p) => n + (p.usd ?? 0), 0) : null;
  const ready = (!takesCommitted || takeCommitted) && (!needsPassword || newAddress.password.length > 0);

  // Enter in the password field must never send: only the hold does.
  const swallow = (event: FormEvent) => event.preventDefault();

  return (
    <form onSubmit={swallow} className="flex flex-col gap-5" aria-describedby="send-review-mode">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="flex items-center gap-2.5 text-sm font-medium">
          <ArrowUpFromLineIcon aria-hidden="true" className={cn("size-5", live ? "text-destructive" : "text-primary")} />
          {t("wallets.transfer.confirmTitle")}
        </span>
        <span id="send-review-mode" data-live={live} className="data-[live=false]:sr-only">
          <ModeIndicator live={live} className="text-xs" />
        </span>
      </div>

      {/* The amount, the way the recipient will see it. */}
      <div className="flex flex-col items-center gap-2 py-1 text-center">
        {single ? (
          <>
            <TokenIcon chain={wallet.chain} asset={single.asset} symbol={single.symbol} size="lg" />
            <p className="text-3xl leading-tight font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-4xl">
              {formatUnits(received(single), single.decimals, 6)} <span className="text-muted-foreground">{single.symbol}</span>
            </p>
          </>
        ) : (
          <>
            <span className="flex -space-x-2">
              {plan.slice(0, 4).map((p) => (
                <TokenIcon key={p.asset} chain={wallet.chain} asset={p.asset} symbol={p.symbol} size="lg" className="ring-2 ring-popover" />
              ))}
            </span>
            <p className="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">{t.plural("wallets.transfer.assetsCount", plan.length)}</p>
          </>
        )}
        {totalUsd !== null && <p className="text-sm text-muted-foreground tabular-nums">≈ {formatUsd(totalUsd)}</p>}
      </div>

      <NotBought symbols={notBought} />

      <dl className="flex flex-col divide-y rounded-xl border bg-card text-sm">
        {!single && (
          <Line label={t("wallets.transfer.received")}>
            <ul className="flex flex-col gap-1.5 min-[400px]:items-end">
              {plan.map((p) => (
                <li key={p.asset} className="flex min-w-0 items-center gap-2">
                  <TokenIcon chain={wallet.chain} asset={p.asset} symbol={p.symbol} size="xs" />
                  <span className="font-medium tabular-nums [overflow-wrap:anywhere]">
                    {formatUnits(received(p), p.decimals, 6)} {p.symbol}
                  </span>
                  {p.usd !== null && <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(p.usd)}</span>}
                </li>
              ))}
            </ul>
          </Line>
        )}
        <Line label={t("wallets.transfer.from")}>
          <span className="font-medium">{wallet.label}</span>
          <span className="block font-mono text-xs text-muted-foreground">{shortMiddle(wallet.address, 6, 6)}</span>
        </Line>
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <dt className="text-muted-foreground">{t("wallets.transfer.recipient")}</dt>
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onChangeRecipient} disabled={pending}>
              {t("wallets.transfer.change")}
            </Button>
          </div>
          <dd className="flex min-w-0 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
              {/* A new address without a name is said once, by its tag. */}
              {!dest.isNew && <DestinationAvatar label={dest.label} icon={dest.icon} size="sm" />}
              {(!dest.isNew || newAddress.saveAs.trim() !== "") && dest.label}
              {dest.own && <Badge variant="neutral">{t("wallets.transfer.yourWallet")}</Badge>}
              {dest.primary && <Badge variant="success">{t("wallets.transfer.primaryTag")}</Badge>}
              {dest.isNew && <Badge variant="warning">{t("wallets.transfer.newTag")}</Badge>}
            </span>
            <AddressBlock address={dest.address} chain={wallet.chain} verify className="-mr-2" />
          </dd>
        </div>
        <Line label={t("wallets.transfer.network")}>
          <span className="inline-flex items-center gap-1.5">
            <ChainIcon chain={wallet.chain} size={16} />
            {chain.name}
          </span>
        </Line>
        <Line label={t("wallets.transfer.networkFee")} className="tabular-nums">
          {fee === null ? (
            <span className="text-muted-foreground">{t("wallets.transfer.feeUnknown")}</span>
          ) : (
            <>
              {t("wallets.transfer.feeValue", { fee: feeText(fee, chain.nativeDecimals), symbol: chain.nativeSymbol })}
              {feeUsd !== null && <span className="block text-xs text-muted-foreground">{formatFeeUsd(feeUsd)}</span>}
            </>
          )}
        </Line>
      </dl>

      {clamped && (
        <p className="text-sm text-muted-foreground">
          {t("wallets.transfer.minusFee", { amount: formatUnits(received(clamped), clamped.decimals, 6), symbol: clamped.symbol })}
        </p>
      )}

      <ExpandableDetails summary={t("wallets.transfer.moreDetails")}>
        <dl className="flex flex-col gap-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("wallets.transfer.transactions")}</dt>
            <dd className="tabular-nums">{t.plural("wallets.transfer.transactionsCount", plan.length)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("wallets.transfer.remaining")}</dt>
            <dd className="text-right">
              {remaining.length === 0 ? (
                <span className="text-muted-foreground">{t("wallets.transfer.remainingNothing")}</span>
              ) : (
                <ul className="flex flex-col items-end gap-1">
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
            </dd>
          </div>
          {solanaRent > 0 && !dest.own && <p className="text-xs text-muted-foreground">{t("wallets.transfer.rentNote", { sol: solanaRent.toFixed(3) })}</p>}
        </dl>
      </ExpandableDetails>

      {takesCommitted && (
        <div className="flex flex-col gap-2">
          <Notice
            tone="warning"
            icon={ShieldAlertIcon}
            title={t("wallets.transfer.committedTitle")}
            detail={t("wallets.transfer.committedDetail", {
              amount: committed.map((p) => `${formatUnits(p.amount, p.decimals, 6)} ${p.symbol}`).join(", "),
            })}
          />
          {!takeCommitted && (
            <Button type="button" variant="outline" className="self-start" onClick={onTakeCommitted} disabled={pending}>
              {t("wallets.transfer.committedTake")}
            </Button>
          )}
        </div>
      )}

      {needsPassword && (
        <div className="flex flex-col gap-2">
          {dest.isNew && (
            <Notice tone="warning" icon={ShieldAlertIcon} title={t("wallets.transfer.newAddressCheckTitle")} detail={t("wallets.transfer.newAddressCheck")} />
          )}
          <Field>
            <FieldLabel htmlFor="send-password">{t(dest.isNew ? "wallets.transfer.masterPassword" : "convert.masterPassword")}</FieldLabel>
            <Input
              id="send-password"
              type="password"
              value={newAddress.password}
              onChange={(ev) => onPassword(ev.target.value)}
              size="xl"
              autoComplete="current-password"
            />
          </Field>
        </div>
      )}

      {error && <FieldError role="alert">{error}</FieldError>}

      {/* The hold stays in view at the bottom of the window however far the review scrolls. */}
      <div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-col gap-3 rounded-b-xl bg-popover px-4 pt-3 pb-4">
        {/* PAPER is said by the label above and the button; LIVE also gets the one consequence that matters. */}
        {live && <p className="text-center text-xs text-foreground">{t("wallets.transfer.irreversible")}</p>}
        <div className="flex items-start gap-2">
          <Button
            type="button"
            variant="ghost"
            className="h-14 shrink-0 rounded-xl px-4"
            onClick={onBack}
            disabled={pending}
            aria-label={t("wallets.transfer.back")}
          >
            <ArrowLeftIcon />
            <span className="hidden sm:inline">{t("wallets.transfer.back")}</span>
          </Button>
          <HoldToConfirm
            destructive={live}
            className="min-w-0 flex-1"
            label={checking ? t("wallets.transfer.rowChecking") : live ? t("hold.toSend") : t("hold.toSimulate")}
            holdingLabel={t("hold.confirming")}
            busyLabel={pending ? t("hold.signing") : null}
            disabled={!ready || checking}
            resetKey={reviewKey(facts)}
            onConfirm={onConfirm}
          />
        </div>
      </div>
    </form>
  );
}
