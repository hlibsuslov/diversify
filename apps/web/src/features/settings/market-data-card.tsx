import { useState } from "react";
import { ChartCandlestickIcon, CoinsIcon, ListIcon, TrendingUpIcon, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import type { Settings } from "@diversify/shared";
import { Switch } from "@/components/ui/switch";
import { useUpdateSettings } from "@/hooks/use-settings";
import { useT, type MessageKey } from "@/lib/i18n";
import { markSaved } from "./saved-marks";
import { ServiceName } from "./service-name";
import { SettingsGroup, SettingsRow, SettingsSaveBar, SettingsSection } from "./settings-section";

type MarketKey = keyof Settings["marketData"];

const MARKET_SOURCES: { key: MarketKey; label: MessageKey | null; name?: string; icon: LucideIcon; description: MessageKey; effect?: MessageKey }[] = [
  {
    key: "dexscreener",
    label: null,
    name: "DexScreener",
    icon: ChartCandlestickIcon,
    description: "settings.form.dexscreenerDesc",
    effect: "settings.advancedForm.dexscreenerOff",
  },
  {
    key: "tokenLists",
    label: "settings.form.tokenLists",
    icon: ListIcon,
    description: "settings.form.tokenListsDesc",
    effect: "settings.advancedForm.tokenListsOff",
  },
  {
    key: "jupiterTokens",
    label: "settings.form.jupiter",
    icon: CoinsIcon,
    description: "settings.form.jupiterDesc",
  },
];

/**
 * Where prices, liquidity and token lists come from. A group saved together (apply model 3): the switches change nothing until
 * Save, and one PATCH sends `marketData` whole. Remounted by its page when the saved values change.
 */
export function MarketDataCard({ settings }: { settings: Settings }) {
  const t = useT();
  const [form, setForm] = useState(settings.marketData);
  const update = useUpdateSettings();
  const dirty = MARKET_SOURCES.some((s) => form[s.key] !== settings.marketData[s.key]);
  const onOff = (on: boolean) => t(on ? "settings.shell.save.on" : "settings.shell.save.off");
  return (
    <SettingsSection id="market-data" icon={TrendingUpIcon} title={t("settings.form.marketTitle")} description={t("settings.form.marketDesc")}>
      <SettingsGroup list>
        {MARKET_SOURCES.map((s) => (
          <SettingsRow
            as="li"
            inline
            key={s.key}
            htmlFor={`md-${s.key}`}
            label={<ServiceName name={s.label ? t(s.label) : (s.name ?? s.key)} icon={s.icon} />}
            help={t(!form[s.key] && s.effect ? s.effect : s.description)}
            was={form[s.key] === settings.marketData[s.key] ? undefined : t("settings.shell.save.was", { value: onOff(settings.marketData[s.key]) })}
          >
            <Switch id={`md-${s.key}`} checked={form[s.key]} onCheckedChange={(v) => setForm((f) => ({ ...f, [s.key]: v }))} />
          </SettingsRow>
        ))}
      </SettingsGroup>
      <SettingsSaveBar
        dirty={dirty}
        pending={update.isPending}
        scope={t("settings.form.marketTitle")}
        savedKey="market-data"
        onSave={() =>
          // mutateAsync: a save remounts this card with the server state. A failure is reported by the query client's toast.
          update.mutateAsync({ marketData: form }).then(
            () => {
              markSaved("market-data");
              toast.success(t("settings.form.saved"));
            },
            () => undefined,
          )
        }
        onDiscard={() => setForm(settings.marketData)}
      >
        {t("settings.advancedForm.appliesNow")}
      </SettingsSaveBar>
    </SettingsSection>
  );
}
