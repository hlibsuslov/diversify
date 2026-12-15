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

/**
 * Network fees of a deposit address in one compact block: a status word on the right, what is there against what is needed, a thin
 * bar, and what is missing. The breakdown and why on request; whether gas tops itself up in one quiet line.
 */
export function NetworkFees({
  wallet,
  tokens,
  forwarding,
  topUp,
  onTopUp,
}: {
  wallet: Wallet;
  tokens: number;
  forwarding: boolean;
  topUp: boolean;
  /** Takes the owner to the address to send the coin to. */
  onTopUp?: () => void;
}) {
  const t = useT();
  const gas = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  if (gas.isPending) return <Skeleton className="h-20 rounded-2xl" role="status" aria-label={t("wallets.gas.loading")} />;
  if (!gas.data) return <p className="px-1 text-sm text-muted-foreground">{t("home.addresses.gasUnavailable")}</p>;
  const meta = CHAINS[wallet.chain];
  const symbol = meta.nativeSymbol;
  const { have, parts, need, short } = feeNeed(wallet.chain, gas.data, tokens, forwarding);
  const fmt = (v: bigint) => formatUnits(v, meta.nativeDecimals, 4);
  const enough = short === 0n;
  const share = need === 0n ? 100 : Math.min(100, Number((have * 10_000n) / need) / 100);
  const partLabel = (key: FeeNeed["parts"][number]["key"]) =>
    key === "fees"
      ? t("strategies.fees.partFees")
      : key === "accounts"
        ? t("strategies.fees.partAccounts", { tokens, sides: forwarding ? 2 : 1 })
        : t("strategies.fees.partReserve");

  return (
    <section aria-label={t("strategies.fees.title")} className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <FuelIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          {t("strategies.fees.title")}
        </h3>
        <p className={cn("flex items-center gap-1.5 text-sm font-medium", enough ? "text-success" : "text-warning")}>
          {enough ? <CircleCheckIcon className="size-4" aria-hidden="true" /> : <CircleAlertIcon className="size-4" aria-hidden="true" />}
          {enough ? t("strategies.fees.enough", { symbol }) : t("strategies.fees.notEnough", { symbol })}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm tabular-nums">
          <span className="font-semibold">{fmt(have)}</span>
          <span className="text-muted-foreground">
            {" "}
            / ≈{fmt(need)} {symbol}
          </span>
        </p>
        {/* biome-ignore lint/a11y/useSemanticElements: <meter> can't be styled alike in every browser; the role says the same. */}
        <div
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share)}
          aria-label={t("strategies.fees.meter", { have: fmt(have), need: fmt(need), symbol })}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <span
            className={cn("block h-full rounded-full transition-[width] duration-300", enough ? "bg-success" : "bg-warning")}
            style={{ width: `${Math.max(share, 2)}%` }}
          />
        </div>
        {!enough && <p className="text-sm font-medium">{t("strategies.fees.missing", { amount: fmt(short), symbol })}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {!enough && onTopUp && (
          <Button type="button" variant="outline" size="sm" onClick={onTopUp}>
            {t("strategies.fees.topUp", { symbol })}
          </Button>
        )}
        {topUp && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <RepeatIcon className="size-3.5" aria-hidden="true" />
            {t("strategies.fees.autoTopUp")}
          </p>
        )}
      </div>

      <ExpandableDetails summary={t("strategies.fees.details")} className="border-t pt-3">
        <dl className="flex flex-col gap-1.5 text-sm tabular-nums">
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
      </ExpandableDetails>
    </section>
  );
}
