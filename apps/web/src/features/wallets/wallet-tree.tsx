import { ChainKey, type PrimaryWallet, type Wallet } from "@diversify/shared";
import {
  ArrowDownRightIcon,
  ChevronRightIcon,
  EyeIcon,
  FileKeyIcon,
  KeyRoundIcon,
  NetworkIcon,
  RepeatIcon,
  ShieldIcon,
  StarIcon,
  WalletIcon,
} from "lucide-react";
import { ChainIcon } from "@/components/common/chain-icon";
import { SectionHead } from "@/components/common/section";
import { Badge } from "@/components/ui/badge";
import { shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { chainShortName } from "./chain-names";
import type { WalletDepositLink } from "./wallet-deposit-links";
import { walletCardId } from "./wallet-role";

const SOURCES = [
  { key: "seed", label: "wallets.card.sourceSeed", Icon: FileKeyIcon },
  { key: "standalone", label: "wallets.tree.standalone", Icon: KeyRoundIcon },
  { key: "contract", label: "wallets.tree.contract", Icon: ShieldIcon },
  { key: "watch", label: "wallets.tree.watch", Icon: EyeIcon },
] as const;

function byChain(wallets: readonly Wallet[]) {
  const groups = new Map<ChainKey, Wallet[]>();
  for (const wallet of wallets) {
    const chain = groups.get(wallet.chain);
    if (chain) chain.push(wallet);
    else groups.set(wallet.chain, [wallet]);
  }
  return groups;
}

/** Key derivation and the independent roles of each address. */
export function WalletTree({
  wallets,
  depositLinks,
  primary,
  primaryPending,
}: {
  wallets: readonly Wallet[];
  depositLinks: ReadonlyMap<string, WalletDepositLink[]>;
  primary: readonly PrimaryWallet[] | undefined;
  primaryPending: boolean;
}) {
  const t = useT();
  const chains = byChain(wallets);
  const primaryByChain = new Map(primary?.map((entry) => [entry.chain, entry]));
  for (const entry of primary ?? []) {
    const chain = ChainKey.safeParse(entry.chain);
    if (chain.success && !chains.has(chain.data)) chains.set(chain.data, []);
  }
  const isPrimary = (wallet: Wallet) => primaryByChain.get(wallet.chain)?.walletId === wallet.id;
  const groups = SOURCES.map((source) => ({ ...source, wallets: wallets.filter((wallet) => wallet.keySource === source.key) })).filter(
    (source) => source.wallets.length > 0,
  );
  if (chains.size === 0) return null;

  return (
    <section aria-labelledby="wallet-hierarchy" className="@container/hierarchy flex min-w-0 flex-col gap-3">
      <SectionHead id="wallet-hierarchy" title={t("wallets.tree.title")} description={t("wallets.tree.description")} />
      <ul className="grid gap-2 @xl/hierarchy:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
        {Array.from(chains, ([chain, members]) => (
          <NetworkRoles
            key={chain}
            chain={chain}
            members={members}
            primary={primaryByChain.get(chain)}
            primaryStatus={primaryPending ? "loading" : primary ? "primaryNotSet" : "primaryUnavailable"}
            deposits={members.filter((wallet) => wallet.role === "deposit" && depositLinks.has(wallet.id)).length}
          />
        ))}
      </ul>
      <ul className="divide-y divide-border/70 border-y border-border/70 empty:hidden">
        {groups.map(({ key, label, Icon, wallets }, index) => (
          <li key={key}>
            <details open={index === 0 || wallets.some(isPrimary)} className="group/source">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 rounded-md px-2 py-2 text-sm font-medium outline-none marker:content-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden">
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/source:rotate-90"
                />
                <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 wrap-anywhere">{t(label)}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{t.plural("wallets.tree.walletCount", wallets.length)}</span>
              </summary>
              <ul className="ms-4 grid gap-2 border-s border-border/70 ps-3 pb-3 sm:ms-7 sm:ps-4 @3xl/hierarchy:grid-cols-[repeat(auto-fit,minmax(20rem,1fr))] @3xl/hierarchy:gap-x-8">
                {Array.from(byChain(wallets), ([chain, members]) => (
                  <li key={chain}>
                    <p className="flex min-h-7 items-center gap-2 text-xs font-medium text-muted-foreground">
                      <ChainIcon chain={chain} size={16} />
                      {chainShortName(chain)}
                    </p>
                    <ul className="ms-2 space-y-1 border-s border-border/70 ps-2.5 sm:ps-3.5">
                      {members.map((wallet) => (
                        <WalletBranch key={wallet.id} wallet={wallet} strategies={depositLinks.get(wallet.id) ?? []} primary={isPrimary(wallet)} />
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

function NetworkRoles({
  chain,
  members,
  primary,
  primaryStatus,
  deposits,
}: {
  chain: ChainKey;
  members: readonly Wallet[];
  primary: PrimaryWallet | undefined;
  primaryStatus: "loading" | "primaryNotSet" | "primaryUnavailable";
  deposits: number;
}) {
  const t = useT();
  const name = chainShortName(chain);
  const label = members.find((wallet) => wallet.id === primary?.walletId)?.label ?? primary?.label;
  return (
    <li className="min-w-0">
      <fieldset className="flex h-full min-w-0 flex-col gap-1.5 rounded-xl border bg-card px-3 pb-2.5">
        <legend className="px-1 text-sm font-medium">
          <span className="inline-flex items-center gap-1.5">
            <ChainIcon chain={chain} size={16} />
            {name}
          </span>
        </legend>
        <dl className="flex min-w-0 flex-col gap-0.5 text-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <dt className="text-muted-foreground">{t("wallets.tree.primaryReturns")}</dt>
            <dd className="min-w-0 font-medium wrap-anywhere">
              {primary
                ? label || (
                    <span data-private className="font-mono">
                      {shortMiddle(primary.address, 6, 4)}
                    </span>
                  )
                : t(`wallets.tree.${primaryStatus}`)}
            </dd>
          </div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <dt className="text-muted-foreground">{t("wallets.tree.strategyDeposits")}</dt>
            <dd className="tabular-nums">{t.plural("wallets.tree.addressCount", deposits)}</dd>
          </div>
        </dl>
      </fieldset>
    </li>
  );
}

function WalletBranch({ wallet, strategies, primary }: { wallet: Wallet; strategies: readonly WalletDepositLink[]; primary: boolean }) {
  const t = useT();
  const open = t("wallets.tree.open", { wallet: wallet.label });
  const path = wallet.keySource === "seed" ? wallet.derivationPath : null;
  return (
    <li className="min-w-0">
      {path && (
        <p className="flex min-w-0 items-baseline gap-1.5 px-1.5 pt-1 text-xs text-muted-foreground">
          <NetworkIcon aria-hidden="true" className="size-3 shrink-0 translate-y-0.5" />
          <span className="sr-only">{t("wallets.card.pathLabel")} </span>
          <code className="min-w-0 font-mono wrap-anywhere">{path}</code>
        </p>
      )}
      <div className={path ? "ms-2 border-s border-border/70 ps-1.5" : undefined}>
        <a
          href={`#${encodeURIComponent(walletCardId(wallet.id))}`}
          aria-label={open}
          title={open}
          className="flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-sm outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <WalletIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="min-w-0 font-medium wrap-anywhere">{wallet.label}</span>
            {primary && (
              <Badge variant="info">
                <StarIcon aria-hidden="true" />
                {t("wallets.tree.primaryReturns")}
              </Badge>
            )}
            {wallet.role === "deposit" &&
              wallet.keySource !== "watch" &&
              (strategies.length > 0 ? (
                <Badge variant="neutral">{t("wallets.tree.strategyDeposits")}</Badge>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {t(wallet.use?.state === "free" ? "wallets.card.roleFree" : "wallets.card.roleUnassigned")}
                </span>
              ))}
            <span data-private className="shrink-0 font-mono text-xs text-muted-foreground">
              {shortMiddle(wallet.address, 6, 4)}
            </span>
          </span>
          <ArrowDownRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </a>
        {strategies.length > 0 && (
          <ul className="ms-3 space-y-0.5 border-s border-border/70 ps-3 pb-1 text-xs text-muted-foreground">
            {strategies.map((strategy) => (
              <li key={strategy.id} className="flex min-w-0 items-start gap-2 py-0.5">
                <RepeatIcon aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
                <span className="min-w-0 wrap-anywhere">
                  {strategy.name}
                  {strategy.role !== "deposit" && <span className="text-muted-foreground"> · {t(`wallets.tree.${strategy.role}`)}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  );
}
