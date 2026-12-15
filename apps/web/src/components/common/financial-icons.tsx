import type { SVGProps } from "react";
import { cn } from "@/lib/utils";

type IconProps = SVGProps<SVGSVGElement> & { size?: number | string };

/**
 * Money-movement icons drawn on lucide's grid (24 px, stroke 2, round caps and joins) so they sit beside its icons at any size and
 * follow `currentColor`. A paper plane means a message; moving money gets a wallet with the direction of the money.
 */
function FinanceIcon({ size = 24, className, children, ...props }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("lucide", className)}
      {...props}
    >
      {children}
    </svg>
  );
}

/** Send: a wallet whose top corner opens into an arrow leaving it, up and to the right. */
export function WalletSendIcon(props: IconProps) {
  return (
    <FinanceIcon {...props}>
      <path d="M20 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M20 13h-3.5a1.5 1.5 0 0 0 0 3H20" />
      <path d="m13 11 8-8" />
      <path d="M15 3h6v6" />
    </FinanceIcon>
  );
}

/** Receive: the same wallet with the arrow coming in. */
export function WalletReceiveIcon(props: IconProps) {
  return (
    <FinanceIcon {...props}>
      <path d="M20 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M20 13h-3.5a1.5 1.5 0 0 0 0 3H20" />
      <path d="m21 3-8 8" />
      <path d="M13 5v6h6" />
    </FinanceIcon>
  );
}

/** Delivery: what was bought goes on from the wallet to another one. */
export function WalletForwardIcon(props: IconProps) {
  return (
    <FinanceIcon {...props}>
      <path d="M15 9V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-2" />
      <path d="M3 9h7" />
      <path d="M11 12h10" />
      <path d="m18 9 3 3-3 3" />
    </FinanceIcon>
  );
}
