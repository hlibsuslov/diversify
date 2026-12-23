import { useId } from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { DropdownMenuRadioGroup } from "@/components/ui/dropdown-menu";
import { segment, SegmentedIndicator, segmentedTrack } from "@/components/ui/segmented-control";
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

const ROW = "flex items-center justify-between gap-2 text-sm";
const TRACK = segmentedTrack();
const TILE = segment({ size: "sm" });

/** Theme row: a label and three icon tiles (menu radio items), so arrows reach each choice and the menu stays open to show it. */
export function ThemeRow() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const label = useId();
  return (
    <div className={ROW}>
      <span id={label}>{t("theme.title")}</span>
      <DropdownMenuRadioGroup aria-labelledby={label} value={theme} onValueChange={(v) => setTheme(v as Theme)} className={TRACK}>
        <SegmentedIndicator />
        {THEMES.map(([value, Icon]) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            aria-label={t(`theme.${value}`)}
            title={t(`theme.${value}`)}
            onSelect={(e) => e.preventDefault()}
            className={TILE}
          >
            <Icon aria-hidden="true" />
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}

export function LanguageRow() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const label = useId();
  return (
    <div className={ROW}>
      <span id={label}>{t("language.title")}</span>
      <DropdownMenuRadioGroup aria-labelledby={label} value={locale} onValueChange={(value) => setLocale(value as Locale)} className={TRACK}>
        <SegmentedIndicator />
        {LOCALES.map((value) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            lang={value}
            aria-label={LOCALE_NAME[value]}
            title={LOCALE_NAME[value]}
            onSelect={(event) => event.preventDefault()}
            className={TILE}
          >
            {LOCALE_CODE[value]}
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}
