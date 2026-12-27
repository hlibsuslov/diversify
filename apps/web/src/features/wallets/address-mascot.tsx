import { useEffect, useState } from "react";
import { LivelyMascot } from "@/components/common/lively-mascot";
import { lengthOf } from "@/components/common/mascot-play";
import { useEngineNews } from "@/features/live/engine-news";

/**
 * Beside a deposit address, in its own place: it points at what is shown below, and when money comes to one of these `wallets` while you look, it
 * catches the coin and puts it away: one round of the film.
 */
export function AddressMascot({ wallets, className }: { wallets: readonly string[]; className?: string }) {
  const { deposit } = useEngineNews();
  const [seen, setSeen] = useState(deposit);
  const comes = deposit !== null && deposit !== seen && wallets.includes(deposit.walletId);
  useEffect(() => {
    if (!comes) return;
    const id = setTimeout(() => setSeen(deposit), lengthOf("receive"));
    return () => clearTimeout(id);
  }, [comes, deposit]);
  return <LivelyMascot leads="window" mood={comes ? "receive" : "present"} live={comes || "once"} className={className} />;
}
