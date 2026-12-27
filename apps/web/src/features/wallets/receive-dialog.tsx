import { useState } from "react";
import type { Strategy, Wallet } from "@diversify/shared";
import { useT } from "@/lib/i18n";
import { takenAt } from "./address-takes";
import { AddressWindow } from "./address-window";

/** Where to send money to one wallet, with a warning when no strategy would invest it. */
export function ReceiveDialog({ wallet, strategies, onClose }: { wallet: Wallet | null; strategies: Strategy[]; onClose: () => void }) {
  const t = useT();
  // Still there while the window goes.
  const [shown, setShown] = useState(wallet);
  if (wallet && wallet !== shown) setShown(wallet);
  if (!shown) return null;
  const { invested, assets } = takenAt(shown, strategies);
  return (
    <AddressWindow
      open={wallet !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t("wallets.receive.dialogTitle", { label: shown.label })}
      address={shown.address}
      chains={[shown.chain]}
      wallets={[shown.id]}
      assets={assets}
      note={invested ? undefined : t("wallets.receive.notInvested")}
    />
  );
}
