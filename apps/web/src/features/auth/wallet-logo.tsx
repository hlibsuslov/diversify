import { useState, type ReactNode } from "react";
import { WalletIcon } from "lucide-react";
import WalletMetamask from "@web3icons/react/icons/wallets/WalletMetamask";
import WalletPhantom from "@web3icons/react/icons/wallets/WalletPhantom";
import { cn } from "@/lib/utils";

/** The two wallets the screens link to when none is installed. Bundled, so no request leaves the browser. */
const BUNDLED = { metamask: WalletMetamask, phantom: WalletPhantom } as const;
export type BundledWallet = keyof typeof BUNDLED;

const bundledFor = (name: string | null): BundledWallet | null => {
  const n = name?.toLowerCase() ?? "";
  return n.includes("metamask") ? "metamask" : n.includes("phantom") ? "phantom" : null;
};

function Tile({ size, className, children }: { size: number; className?: string; children: ReactNode }) {
  return (
    <span
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%]", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}

/** A wallet we bundle the logo of (MetaMask, Phantom). */
export function BundledWalletLogo({ wallet, size = 24 }: { wallet: BundledWallet; size?: number }) {
  const Icon = BUNDLED[wallet];
  return (
    <Tile size={size}>
      <Icon size={size} variant="background" className="size-full" />
    </Tile>
  );
}

/**
 * The icon the wallet announced itself with. If it is missing or fails to load: our bundled logo for MetaMask
 * and Phantom, otherwise a neutral wallet glyph.
 */
export function WalletLogo({ name, icon, size = 24 }: { name: string | null; icon: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (icon && !broken) {
    return (
      <Tile size={size}>
        <img src={icon} alt="" width={size} height={size} draggable={false} className="size-full object-contain" onError={() => setBroken(true)} />
      </Tile>
    );
  }
  const bundled = bundledFor(name);
  if (bundled) return <BundledWalletLogo wallet={bundled} size={size} />;
  return (
    <Tile size={size} className="bg-muted text-muted-foreground">
      <WalletIcon style={{ width: size * 0.6, height: size * 0.6 }} />
    </Tile>
  );
}
