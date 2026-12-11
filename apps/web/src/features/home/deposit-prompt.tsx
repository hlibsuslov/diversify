import { Link } from "react-router";
import { ArrowDownToLineIcon, ArrowRightIcon } from "lucide-react";
import { CHAINS, type Wallet } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { Surface } from "@/components/common/section";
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
    <Surface className="flex flex-col gap-5 bg-info-soft p-6 ring-info/20 md:flex-row md:items-center md:gap-8 md:p-8">
      <div className="flex items-center gap-4 md:w-72 md:shrink-0">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <ArrowDownToLineIcon className="size-5" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-0.5">
          <p className="text-lg font-semibold">{t("home.deposit.title")}</p>
          <p className="text-sm text-muted-foreground">{t("home.deposit.subtitle")}</p>
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="flex min-w-0 flex-1 flex-col gap-1">
          {rows.map((w) => (
            <li key={w.id} className="flex items-center gap-3 rounded-2xl bg-card/70 px-4 py-2.5">
              <ChainIcon chain={w.chain} size={24} />
              <span className="font-medium">{CHAINS[w.chain].name.replace("BNB Smart Chain", "BNB Chain")}</span>
              <span className="ml-auto truncate font-mono text-sm text-muted-foreground">{shortMiddle(w.address, 8, 6)}</span>
              <CopyButton value={w.address} label={t("home.deposit.copy", { chain: CHAINS[w.chain].name })} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="flex-1 text-muted-foreground">{t("home.deposit.noAddress")}</p>
      )}
      <Button asChild size="lg" className="h-11 rounded-xl px-5 text-base md:shrink-0">
        <Link to="/wallets">
          {rows.length > 0 ? t("home.deposit.qr") : t("home.deposit.create")} <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
    </Surface>
  );
}
