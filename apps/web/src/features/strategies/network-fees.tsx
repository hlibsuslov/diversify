import { useId } from "react";
import { CircleAlertIcon, CircleCheckIcon, FuelIcon, RepeatIcon } from "lucide-react";
import { CHAINS, formatUnits, type Wallet } from "@diversify/shared";
import { ExpandableDetails } from "@/components/common/expandable-details";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWalletGas } from "@/hooks/use-wallets";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * What a new address needs before its first buy, so funding works in one go. On Solana every new token needs an account (about
 * 0.003 SOL for xStocks-style tokens) on this wallet, and again at the receiver when forwarding; EVM chains only need the fee
 * reserve. The same estimate as before this view was redesigned: only the way it is shown changed.
 */
const SOL_ACCOUNT_LAMPORTS = 3_000_000n;
const SOL_FEES_LAMPORTS = 5_000_000n;

export interface FeeNeed {
  have: bigint;
  /** Each part of what is needed, in the order shown. */
  parts: { key: "fees" | "accounts" | "reserve"; amount: bigint }[];
  need: bigint;
  short: bigint;
}

export function feeNeed(chain: Wallet["chain"], gas: { native: string; reserve: string }, tokens: number, forwarding: boolean): FeeNeed {
  const have = BigInt(gas.native);
  const parts: FeeNeed["parts"] =
    chain === "solana"
      ? [
          { key: "fees", amount: SOL_FEES_LAMPORTS },
          { key: "accounts", amount: SOL_ACCOUNT_LAMPORTS * BigInt(tokens) * (forwarding ? 2n : 1n) },
        ]
      : [{ key: "reserve", amount: BigInt(gas.reserve) }];
  const need = parts.reduce((n, p) => n + p.amount, 0n);
  return { have, parts, need, short: need > have ? need - have : 0n };
}

/** Fee balance and status in one disclosure row, with the shortfall and its action always visible. */
export function NetworkFees({
  wallet,
  tokens,
  forwarding,
  topUp,
  onTopUp,
  showChain = false,
}: {
  wallet: Wallet;
  tokens: number;
  forwarding: boolean;
  topUp: boolean;
  /** Takes the owner to the address to send the coin to. */
  onTopUp?: () => void;
  /** Names the chain in the title, where one address has a row per chain. */
  showChain?: boolean;
}) {
  const t = useT();
  const titleId = useId();
  const gas = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  if (gas.isPending) return <Skeleton className="h-8 w-48 max-w-full rounded" role="status" aria-label={t("wallets.gas.loading")} />;
  if (!gas.data) return <p className="border-t pt-3 text-sm text-muted-foreground">{t("home.addresses.gasUnavailable")}</p>;
  const meta = CHAINS[wallet.chain];
  const symbol = meta.nativeSymbol;
  const { have, parts, need, short } = feeNeed(wallet.chain, gas.data, tokens, forwarding);
  const fmt = (v: bigint) => formatUnits(v, meta.nativeDecimals, 4);
  const enough = short === 0n;
  const partLabel = (key: FeeNeed["parts"][number]["key"]) =>
    key === "fees"
      ? t("strategies.fees.partFees")
      : key === "accounts"
        ? t("strategies.fees.partAccounts", { tokens, sides: forwarding ? 2 : 1 })
        : t("strategies.fees.partReserve");

  return (
    <section aria-labelledby={titleId} className="relative min-w-0 border-t pt-2">
      <h3 id={titleId} className="sr-only">
        {t("strategies.fees.title")}
        {showChain ? ` · ${CHAINS[wallet.chain].name}` : ""}
      </h3>
      <ExpandableDetails
        summary={
          <span className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
            <span className="inline-flex items-center gap-2 font-medium text-foreground">
              <FuelIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              {t("strategies.fees.title")}
              {showChain && <span className="font-normal text-muted-foreground">· {CHAINS[wallet.chain].name}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span aria-hidden="true" className="text-muted-foreground tabular-nums">
                {fmt(have)} / ≈{fmt(need)} {symbol}
              </span>
              <span className="sr-only">{t("strategies.fees.balance", { have: fmt(have), need: fmt(need), symbol })}</span>
              <span className={cn("inline-flex items-center gap-1.5 font-medium", enough ? "text-success" : "text-warning")}>
                {enough ? (
                  <CircleCheckIcon className="size-4 shrink-0" aria-hidden="true" />
                ) : (
                  <CircleAlertIcon className="size-4 shrink-0" aria-hidden="true" />
                )}
                {enough ? t("strategies.fees.enough", { symbol }) : t("strategies.fees.notEnough", { symbol })}
              </span>
            </span>
          </span>
        }
        summaryClassName="min-h-9 gap-3 py-1"
      >
        <dl className="flex max-w-xl flex-col gap-1.5 text-sm tabular-nums">
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{t("strategies.fees.available")}</dt>
            <dd>
              {fmt(have)} {symbol}
            </dd>
          </div>
          {parts.map((p) => (
            <div key={p.key} className="flex justify-between gap-4">
              <dt className="text-muted-foreground">{partLabel(p.key)}</dt>
              <dd>
                ≈{fmt(p.amount)} {symbol}
              </dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 border-t pt-1.5 font-medium">
            <dt>{enough ? t("strategies.fees.needed") : t("strategies.fees.stillNeeded")}</dt>
            <dd>
              ≈{fmt(enough ? need : short)} {symbol}
            </dd>
          </div>
        </dl>
        {wallet.chain === "solana" && tokens > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">{t("strategies.deposit.gasWhy", { tokens, sides: forwarding ? 2 : 1 })}</p>
        )}
        {topUp && (
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <RepeatIcon className="size-3.5 shrink-0" aria-hidden="true" />
            {t("strategies.fees.autoTopUp")}
          </p>
        )}
      </ExpandableDetails>
      {!enough && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 ps-6">
          <p className="text-sm font-medium">{t("strategies.fees.missing", { amount: fmt(short), symbol })}</p>
          {onTopUp && (
            <Button type="button" variant="link" size="sm" className="px-0" onClick={onTopUp}>
              {t("strategies.fees.topUp", { symbol })}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
