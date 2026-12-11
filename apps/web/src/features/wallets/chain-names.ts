import { CHAINS, type ChainKey } from "@diversify/shared";
import { tNow } from "@/lib/i18n";

/** "BNB Smart Chain (testnet)" reads as "BNB Chain" in buttons and tabs. */
export const chainShortName = (key: ChainKey): string =>
  CHAINS[key].name.replace(" (testnet)", tNow("wallets.testSuffix")).replace("BNB Smart Chain", "BNB Chain");
