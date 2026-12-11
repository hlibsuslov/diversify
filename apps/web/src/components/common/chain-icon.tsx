import type { ComponentType } from "react";
import { FlaskConicalIcon } from "lucide-react";
import NetworkBinanceSmartChain from "@web3icons/react/icons/networks/NetworkBinanceSmartChain";
import NetworkBinanceSmartChainTestnet from "@web3icons/react/icons/networks/NetworkBinanceSmartChainTestnet";
import NetworkEthereum from "@web3icons/react/icons/networks/NetworkEthereum";
import NetworkSepolia from "@web3icons/react/icons/networks/NetworkSepolia";
import NetworkSolana from "@web3icons/react/icons/networks/NetworkSolana";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { cn } from "@/lib/utils";

type IconComponent = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background"; className?: string }>;

/** Only the icons we use are imported, so the rest of the library stays out of the bundle. */
const ICONS: Partial<Record<ChainKey, IconComponent>> = {
  ethereum: NetworkEthereum,
  bsc: NetworkBinanceSmartChain,
  solana: NetworkSolana,
  sepolia: NetworkSepolia,
  "bsc-testnet": NetworkBinanceSmartChainTestnet,
  "solana-devnet": NetworkSolana,
};

/** Chain logo. Testnets are dimmed; the simulator gets a neutral flask. */
export function ChainIcon({ chain, size = 16, className }: { chain: ChainKey; size?: number; className?: string }) {
  const Icon = ICONS[chain];
  const testnet = CHAINS[chain].testnet;
  if (!Icon) {
    return (
      <span
        className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground", className)}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <FlaskConicalIcon style={{ width: size * 0.6, height: size * 0.6 }} />
      </span>
    );
  }
  return (
    <span className={cn("inline-flex shrink-0", testnet && "opacity-70", className)} style={{ width: size, height: size }} aria-hidden="true">
      <Icon size={size} variant="branded" />
    </span>
  );
}

/** Icon followed by the chain name, for selects and lists. */
export function ChainLabel({ chain, size = 16, short = false, className }: { chain: ChainKey; size?: number; short?: boolean; className?: string }) {
  const name = CHAINS[chain].name;
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <ChainIcon chain={chain} size={size} />
      <span>{short ? name.replace(" (testnet)", "").replace("BNB Smart Chain", "BNB Chain") : name}</span>
    </span>
  );
}
