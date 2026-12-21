import { useId, type ComponentProps } from "react";
import { ArrowRightIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyTextButton } from "@/components/common/copy-button";
import { useT, type MessageKey } from "@/lib/i18n";
import { useWalletScan, type DiscoveredWallet, type WalletKind } from "./wallet-discovery";
import { isPhone, walletAppLinks } from "./wallet-app-links";
import { BundledWalletLogo, WalletLogo, type BundledWallet } from "./wallet-logo";

/** Where to get a wallet when none is installed. Plain links the owner opens; nothing is requested from here. */
const INSTALL: Record<BundledWallet, { href: string; label: MessageKey }> = {
  metamask: { href: "https://metamask.io/download/", label: "auth.picker.getMetaMask" },
  phantom: { href: "https://phantom.com/download", label: "auth.picker.getPhantom" },
};
const RECOMMENDED: Record<WalletKind, BundledWallet> = { evm: "metamask", solana: "phantom" };

function ExternalLink({ children, ...props }: ComponentProps<"a">) {
  const t = useT();
  return (
    <a {...props} target="_blank" rel="noreferrer noopener">
      {children}
      <span className="sr-only"> {t("auth.picker.newTab")}</span>
    </a>
  );
}

function WalletLink({ wallet, href, label }: { wallet: BundledWallet; href: string; label: MessageKey }) {
  const t = useT();
  return (
    <Button asChild variant="outline" size="2xl" className="w-full min-w-0 justify-start gap-3 px-4 text-sm">
      <ExternalLink href={href}>
        <BundledWalletLogo wallet={wallet} size={20} />
        <span className="min-w-0 flex-1 truncate text-left">{t(label)}</span>
        <ExternalLinkIcon className="shrink-0 text-muted-foreground" aria-hidden="true" />
      </ExternalLink>
    </Button>
  );
}

/** On a phone the wallet is an app, not an extension: the panel has to be opened in the app's own browser. */
function OpenInWalletApp() {
  const t = useT();
  const links = walletAppLinks(window.location);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <p className="font-medium">{t("auth.picker.phoneTitle")}</p>
        <p className="text-sm text-balance text-muted-foreground">{t(links ? "auth.picker.phoneDesc" : "auth.picker.phoneCopyDesc")}</p>
      </div>
      {links ? (
        <div className="grid gap-2">
          <WalletLink wallet="metamask" href={links.metamask} label="auth.picker.openMetaMask" />
          <WalletLink wallet="phantom" href={links.phantom} label="auth.picker.openPhantom" />
        </div>
      ) : (
        <CopyTextButton value={window.location.origin} variant="outline" className="min-h-12 w-full rounded-xl">
          {t("auth.picker.copyPanelAddress")}
        </CopyTextButton>
      )}
    </div>
  );
}

/** No wallet of either kind: say so, link to the two common ones, and offer a reload once one is installed. */
function NoWallet() {
  const t = useT();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 text-center">
        <p className="font-medium">{t("auth.picker.noneTitle")}</p>
        <p className="text-sm text-balance text-muted-foreground">{t("auth.picker.noneDesc")}</p>
      </div>
      {/* One per row: the column is narrow, and long translations ("Отримати MetaMask") must never overflow. */}
      <div className="grid gap-2">
        <WalletLink wallet="metamask" {...INSTALL.metamask} />
        <WalletLink wallet="phantom" {...INSTALL.phantom} />
      </div>
      <Button type="button" variant="ghost" size="xl" className="self-center text-muted-foreground" onClick={() => window.location.reload()}>
        <RefreshCwIcon data-icon="inline-start" />
        {t("auth.picker.reload")}
      </Button>
    </div>
  );
}

function GroupTitle({ kind, id }: { kind: WalletKind; id: string }) {
  const t = useT();
  return (
    <p id={id} className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
      {kind === "evm" ? (
        <span className="flex items-center gap-1">
          <ChainIcon chain="ethereum" size={16} />
          <ChainIcon chain="bsc" size={16} />
        </span>
      ) : (
        <ChainIcon chain="solana" size={16} />
      )}
      {t(kind === "evm" ? "auth.picker.evmGroup" : "auth.picker.solanaGroup")}
    </p>
  );
}

function WalletRow({
  wallet,
  pending,
  disabled,
  onSelect,
}: {
  wallet: DiscoveredWallet;
  pending: boolean;
  disabled: boolean;
  onSelect: (wallet: DiscoveredWallet) => void;
}) {
  const t = useT();
  const label = wallet.name ?? t(wallet.kind === "evm" ? "auth.picker.browserWallet" : "auth.picker.solanaWallet");
  return (
    <Button
      type="button"
      variant="outline"
      size="2xl"
      className="w-full min-w-0 gap-3 px-4 text-sm"
      disabled={disabled}
      aria-busy={pending || undefined}
      onClick={() => onSelect(wallet)}
    >
      <WalletLogo name={wallet.name} icon={wallet.icon} size={24} />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {pending ? (
        <span className="flex shrink-0 items-center gap-2 text-xs font-normal text-muted-foreground">
          <Spinner />
          {t("auth.signIn.waiting")}
        </span>
      ) : (
        <ArrowRightIcon className="shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
    </Button>
  );
}

function Group({
  kind,
  wallets,
  pendingId,
  disabled,
  onSelect,
}: {
  kind: WalletKind;
  wallets: DiscoveredWallet[];
  pendingId: string | null;
  disabled: boolean;
  onSelect: (wallet: DiscoveredWallet) => void;
}) {
  const t = useT();
  const id = useId();
  const recommended = RECOMMENDED[kind];
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
      <GroupTitle kind={kind} id={id} />
      {wallets.length > 0 ? (
        wallets.map((w) => <WalletRow key={w.id} wallet={w} pending={pendingId === w.id} disabled={disabled} onSelect={onSelect} />)
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(kind === "evm" ? "auth.picker.noEvm" : "auth.picker.noSolana")}{" "}
          <ExternalLink
            href={INSTALL[recommended].href}
            className="inline-flex items-center gap-1 rounded-sm font-medium text-link underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            {t(INSTALL[recommended].label)}
            <ExternalLinkIcon className="size-3" aria-hidden="true" />
          </ExternalLink>
        </p>
      )}
    </div>
  );
}

/**
 * The wallets installed in this browser, one button each with the icon the wallet announced, grouped by chain.
 * Shared by sign-in and by "add a wallet" in the account settings. The caller decides what choosing one does. `openInApp`: a phone
 * without a wallet is sent to a wallet app instead of to an extension; it starts signed out there, so only sign-in offers it.
 */
export function WalletPicker({
  onSelect,
  pendingId = null,
  disabled = false,
  openInApp = false,
}: {
  onSelect: (wallet: DiscoveredWallet) => void;
  pendingId?: string | null;
  disabled?: boolean;
  openInApp?: boolean;
}) {
  const t = useT();
  const { wallets, scanning } = useWalletScan();
  const busy = disabled || pendingId !== null;

  if (wallets.length === 0) {
    return scanning ? (
      <div className="flex flex-col gap-2" role="status" aria-label={t("auth.picker.scanning")}>
        <Skeleton className="min-h-12 w-full rounded-xl" />
      </div>
    ) : openInApp && isPhone(navigator) ? (
      <OpenInWalletApp />
    ) : (
      <NoWallet />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <Group kind="evm" wallets={wallets.filter((w) => w.kind === "evm")} pendingId={pendingId} disabled={busy} onSelect={onSelect} />
      <Group kind="solana" wallets={wallets.filter((w) => w.kind === "solana")} pendingId={pendingId} disabled={busy} onSelect={onSelect} />
    </div>
  );
}
