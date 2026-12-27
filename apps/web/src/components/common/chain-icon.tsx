import { useId, type ComponentType } from "react";
import { FlaskConicalIcon } from "lucide-react";
import NetworkBinanceSmartChain from "@web3icons/react/icons/networks/NetworkBinanceSmartChain";
import NetworkBinanceSmartChainTestnet from "@web3icons/react/icons/networks/NetworkBinanceSmartChainTestnet";
import NetworkEthereum from "@web3icons/react/icons/networks/NetworkEthereum";
import NetworkSepolia from "@web3icons/react/icons/networks/NetworkSepolia";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { cn } from "@/lib/utils";

type IconComponent = ComponentType<{ size?: number; variant?: "branded" | "mono" | "background"; className?: string }>;

const SOLANA_BARS = [
  {
    key: "top",
    path: "M18.413 7.902a.62.62 0 0 1-.411.163H3.58c-.512 0-.77-.585-.416-.928l2.369-2.284a.6.6 0 0 1 .41-.169H20.42c.517 0 .77.59.41.935z",
    from: "#599DB0",
    to: "#47F8C3",
  },
  {
    key: "middle",
    path: "M18.413 10.473a.62.62 0 0 0-.411-.158H3.58c-.512 0-.77.58-.416.923l2.369 2.29c.111.103.257.16.41.163H20.42c.517 0 .77-.586.41-.928z",
    from: "#778CBF",
    to: "#5DCDC9",
  },
  {
    key: "bottom",
    path: "M18.413 19.158a.62.62 0 0 1-.411.158H3.58c-.512 0-.77-.58-.416-.923l2.369-2.29a.6.6 0 0 1 .41-.163H20.42c.517 0 .77.586.41.928z",
    from: "#C44FE2",
    to: "#73B0D0",
  },
];

/** Branded geometry from Web3 Icons, with per-instance paint IDs so hidden icons cannot swallow visible ones. */
function SolanaNetworkIcon({ size = 24 }: { size?: number }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        {SOLANA_BARS.map(({ key, from, to }) => (
          <linearGradient id={`${id}-${key}`} key={key}>
            <stop stopColor={from} />
            <stop offset={1} stopColor={to} />
          </linearGradient>
        ))}
      </defs>
      {SOLANA_BARS.map(({ key, path }) => (
        <path key={key} d={path} fill={`url(#${id}-${key})`} />
      ))}
    </svg>
  );
}

/** Only the icons we use are imported, so the rest of the library stays out of the bundle. */
const ICONS: Partial<Record<ChainKey, IconComponent>> = {
  ethereum: NetworkEthereum,
  bsc: NetworkBinanceSmartChain,
  solana: SolanaNetworkIcon,
  sepolia: NetworkSepolia,
  "bsc-testnet": NetworkBinanceSmartChainTestnet,
  "solana-devnet": SolanaNetworkIcon,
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
    <span
      data-slot="chain-icon"
      data-chain={chain}
      className={cn("inline-flex shrink-0", testnet && "opacity-70", className)}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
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
