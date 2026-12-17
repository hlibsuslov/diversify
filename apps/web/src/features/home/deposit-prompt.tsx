import { Link } from "react-router";
import { ArrowDownToLineIcon, ArrowRightIcon } from "lucide-react";
import { CHAINS, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { Notice } from "@/components/common/notice";
import { useDeposits } from "@/hooks/use-activity";
import { useWallets } from "@/hooks/use-wallets";
import { ORDERED_CHAIN_KEYS } from "@/lib/chains";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";

/** One deposit address per chain, first deposit wallet wins. */
function addressPerChain(wallets: Wallet[]): Wallet[] {
  const usable = wallets.filter((w) => w.role === "deposit" && w.enabled && CHAINS[w.chain].kind !== "mock");
  return ORDERED_CHAIN_KEYS.flatMap((k) => usable.find((w) => w.chain === k) ?? []);
}

/** Only until the first deposit arrives: the one thing to do is send funds. */
export function DepositPrompt() {
  const t = useT();
  const deposits = useDeposits({ limit: 1, offset: 0 });
  const wallets = useWallets();
  if (deposits.data?.total !== 0 || !wallets.data) return null;
  const rows = addressPerChain(wallets.data).slice(0, 3);

  return (
    <div className="min-w-0">
      <Notice
        icon={ArrowDownToLineIcon}
        title={t("home.deposit.title")}
        detail={t("home.deposit.subtitle")}
        actions={
          <Button asChild size="lg">
            <Link to="/wallets">
              {rows.length > 0 ? t("home.deposit.qr") : t("home.deposit.create")} <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        }
      />
      {rows.length > 0 ? (
        <ul className="divide-y divide-border/70 pl-8">
          {rows.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <ChainIcon chain={w.chain} size={17} />
              <span className="min-w-0 text-sm font-medium">{CHAINS[w.chain].name.replace("BNB Smart Chain", "BNB Chain")}</span>
              <span className="ml-auto min-w-0 truncate font-mono text-sm text-muted-foreground">{shortMiddle(w.address, 8, 6)}</span>
              <CopyButton value={w.address} label={t("home.deposit.copy", { chain: CHAINS[w.chain].name })} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="pl-8 text-sm text-muted-foreground">{t("home.deposit.noAddress")}</p>
      )}
    </div>
  );
}
