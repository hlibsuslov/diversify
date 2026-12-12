import { CoinsIcon, RepeatIcon, ShoppingBasketIcon } from "lucide-react";
import { SubNav } from "@/components/layout/sub-nav";
import { useT } from "@/lib/i18n";

/** Strategies · Baskets · Tokens: one section, three views. */
export function StrategiesNav() {
  const t = useT();
  return (
    <SubNav
      label={t("strategies.nav.label")}
      items={[
        { to: "/strategies", label: t("strategies.nav.strategies"), end: true, icon: RepeatIcon },
        { to: "/strategies/baskets", label: t("strategies.nav.baskets"), icon: ShoppingBasketIcon },
        { to: "/strategies/tokens", label: t("strategies.nav.tokens"), icon: CoinsIcon },
      ]}
    />
  );
}
