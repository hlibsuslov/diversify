import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react";
import { CHAINS, explorerUrl, formatUnits, type Wallet } from "@diversify/shared";
import { useWalletGas } from "@/hooks/use-wallets";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { SourcesGear } from "@/components/common/sources-gear";
import { chainShortName } from "@/features/wallets/chain-names";
import { QrCode } from "@/features/wallets/qr-code";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PayHint } from "./pay-hint";
import { Heading } from "./strategy-ui";

interface Props {
  wallet: Wallet;
  /** What the strategy pays with: decides what the address asks to be sent. */
  triggerAssets: readonly string[];
  gasTopUp: boolean;
  /** How many tokens the strategy buys: on Solana each one needs a token account. */
  tokens?: number;
  forwarding?: boolean;
  /** Other strategies that deposit into the same address. */
  sharedWith?: number;
}

/**
 * Where to send money: the network first, then the address with its QR code, and whether the address has gas
 * for the first buy. Everything needed to fund the strategy fits on one screen.
 */
export function DepositAddress({ wallet, triggerAssets, gasTopUp, tokens = 0, forwarding = false, sharedWith = 0 }: Props) {
  const t = useT();
  const chain = CHAINS[wallet.chain];
  const network = chainShortName(wallet.chain);
  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t("strategies.deposit.title")} className="flex flex-col gap-5 rounded-2xl border bg-card p-4 sm:p-5">
        <div className="flex flex-col gap-3">
          <Heading>{t("strategies.source.network")}</Heading>
          <p className="flex items-center gap-3 text-lg leading-none font-semibold">
            <ChainIcon chain={wallet.chain} size={32} />
            {network}
          </p>
          <p className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              <span className="font-medium">{t("strategies.deposit.sendOnly", { chain: network })}</span> {t("strategies.deposit.lostWarning")}
            </span>
          </p>
        </div>
        <div className="flex flex-col items-center gap-5 border-t pt-5 sm:flex-row sm:items-start sm:gap-6">
          <div className="w-44 shrink-0">
            <QrCode value={wallet.address} label={t("strategies.deposit.qr", { chain: chain.name })} className="ring-1 ring-foreground/10" />
          </div>
          <div className="flex w-full min-w-0 flex-1 flex-col gap-3">
            <Heading>{t("strategies.deposit.title")}</Heading>
            <PayHint chain={wallet.chain} assets={triggerAssets} />
            <p className="rounded-lg bg-muted/60 px-3 py-2.5 font-mono text-sm leading-relaxed break-all select-all">{wallet.address}</p>
            <div className="flex flex-wrap items-center gap-2">
              <CopyTextButton value={wallet.address} size="lg" variant="default">
                {t("explorer.copyAddress")}
              </CopyTextButton>
              {wallet.chain !== "mock" && (
                <>
                  <Button asChild variant="outline" size="icon-lg">
                    <a
                      href={explorerUrl(wallet.chain, "address", wallet.address)}
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label={t("explorer.openAddress")}
                    >
                      <ExternalLinkIcon />
                    </a>
                  </Button>
                  <SourcesGear section="explorers" />
                </>
              )}
            </div>
          </div>
        </div>
      </section>
      <GasNeed wallet={wallet} tokens={tokens} forwarding={forwarding} topUp={gasTopUp} />
      {sharedWith > 0 && <p className="px-1 text-sm text-muted-foreground">{t.plural("strategies.cards.sharedWith", sharedWith)}</p>}
    </div>
  );
}

/**
 * What a new address needs before its first buy, so funding works in one go. On Solana every new token needs an
 * account (about 0.003 SOL for xStocks-style tokens) on this wallet, and again at the receiver when forwarding;
 * EVM chains only need the fee reserve.
 */
const SOL_ACCOUNT_LAMPORTS = 3_000_000n;
const SOL_FEES_LAMPORTS = 5_000_000n;

function GasNeed({ wallet, tokens, forwarding, topUp }: { wallet: Wallet; tokens: number; forwarding: boolean; topUp: boolean }) {
  const t = useT();
  const gas = useWalletGas(wallet.id, wallet.hasKey);
  if (!wallet.hasKey) return null;
  if (gas.isPending) return <Skeleton className="h-24 rounded-2xl" role="status" aria-label={t("wallets.gas.loading")} />;
  if (!gas.data) return <p className="px-1 text-sm text-muted-foreground">{t("home.addresses.gasUnavailable")}</p>;
  const meta = CHAINS[wallet.chain];
  const have = BigInt(gas.data.native);
  const need = wallet.chain === "solana" ? SOL_FEES_LAMPORTS + SOL_ACCOUNT_LAMPORTS * BigInt(tokens) * (forwarding ? 2n : 1n) : BigInt(gas.data.reserve);
  const short = need > have ? need - have : 0n;
  const fmt = (v: bigint) => formatUnits(v, meta.nativeDecimals, 4);
  return (
    <section
      aria-label={t("strategies.deposit.gasTitle")}
      className={cn("flex flex-col gap-2 rounded-2xl border p-4 sm:p-5", short > 0n ? "border-warning/40 bg-warning-soft/60" : "bg-card")}
    >
      <div className="flex items-center justify-between gap-3 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <span aria-hidden="true" className={cn("size-2 rounded-full", short > 0n ? "bg-warning" : "bg-success")} />
          {t("strategies.deposit.gasTitle")}
        </p>
        <p className="text-muted-foreground tabular-nums">
          {t("strategies.deposit.gasHaveNeed", { have: fmt(have), need: fmt(need), symbol: meta.nativeSymbol })}
        </p>
      </div>
      {short > 0n ? (
        <p className="text-sm font-medium text-warning">{t("strategies.deposit.gasSend", { amount: fmt(short), symbol: meta.nativeSymbol })}</p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("strategies.deposit.gasOk")}</p>
      )}
      {wallet.chain === "solana" && tokens > 0 && (
        <p className="text-xs text-muted-foreground">{t("strategies.deposit.gasWhy", { tokens, sides: forwarding ? 2 : 1 })}</p>
      )}
      {topUp && <p className="text-xs text-muted-foreground">{t("strategies.source.gasTopUp")}</p>}
    </section>
  );
}
