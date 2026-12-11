import { useState } from "react";
import { FlaskConicalIcon } from "lucide-react";
import { CHAINS, type ChainKey, type ChainStatus, type Wallet } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead } from "@/components/common/section";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import { CreateVaultDialog } from "./create-vault-dialog";

function VaultState({ vaults }: { vaults: Wallet[] }) {
  const t = useT();
  if (vaults.length === 0) return null;
  const active = vaults.filter((v) => v.vault?.deployed).length;
  const waiting = vaults.length - active;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {active > 0 && <Badge variant="success">{t("wallets.contract.active", { count: active })}</Badge>}
      {waiting > 0 && <Badge variant="info">{t("wallets.contract.confirming", { count: waiting })}</Badge>}
    </span>
  );
}

/**
 * Advanced, experimental alternative to bot wallets: a contract the owner controls, where the server only holds a limited operator key.
 * Until a network has the contract deployed it is one quiet line, not a call to action.
 */
export function ContractWalletCard({ chains, status, wallets }: { chains: ChainKey[]; status: ChainStatus[]; wallets: Wallet[] }) {
  const t = useT();
  const [creating, setCreating] = useState<ChainKey | null>(null);
  const rows = chains
    .filter((c) => CHAINS[c].kind === "evm")
    .map((chain) => ({
      chain,
      available: status.find((c) => c.key === chain)?.vaultAvailable ?? false,
      vaults: wallets.filter((w) => w.chain === chain && w.keySource === "contract"),
    }))
    .filter((r) => r.available || r.vaults.length > 0);

  return (
    <section aria-labelledby="wallets-contract" className="flex flex-col gap-4 border-t border-border/70 pt-8">
      <SectionHead
        id="wallets-contract"
        title={
          <span className="flex flex-wrap items-center gap-2">
            {t("wallets.contract.title")}
            <Badge variant="info">{t("wallets.contract.badge")}</Badge>
          </span>
        }
        description={t("wallets.contract.desc")}
      />
      {rows.length === 0 ? (
        <p className="flex items-start gap-2.5 text-sm text-muted-foreground">
          <FlaskConicalIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t("wallets.contract.comingLater")}</span>
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/70 rounded-2xl bg-card px-4 ring-1 ring-foreground/10 sm:px-5">
          {rows.map(({ chain, available, vaults }) => (
            <li key={chain} className="flex min-h-[4.5rem] items-center gap-3 py-3 sm:gap-4">
              <ChainIcon chain={chain} size={32} className={available ? undefined : "opacity-60"} />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                <p className={available ? "text-base font-semibold" : "text-base font-semibold text-muted-foreground"}>{chainShortName(chain)}</p>
                <VaultState vaults={vaults} />
              </div>
              {available && (
                <Button
                  variant="outline"
                  className="h-10 shrink-0 rounded-xl px-4 text-sm"
                  onClick={() => setCreating(chain)}
                  aria-label={t("wallets.contract.createAria", { chain: chainShortName(chain) })}
                >
                  {t("wallets.contract.create")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <CreateVaultDialog chain={creating} onClose={() => setCreating(null)} />
    </section>
  );
}
