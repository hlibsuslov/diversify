import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { DropdownMenuRadioGroup } from "@/components/ui/dropdown-menu";
import { segment, SegmentedIndicator, segmentedTrack } from "@/components/ui/segmented-control";
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

const TRACK = segmentedTrack({ width: "full" });
/** As low as the small segment with a mouse, a full 40 px target under a finger. */
const TILE = cn(segment({ size: "sm", width: "full" }), "pointer-coarse:h-[40px] aria-checked:focus-visible:hover:no-underline");
/** The chosen segment shows the keyboard with an underline, which an icon doesn't have: draw the same line under it. */
const ICON_TILE = cn(
  TILE,
  "relative after:absolute after:bottom-[3px] after:h-px after:w-4 after:bg-foreground/50 after:opacity-0 aria-checked:focus-visible:not-hover:after:opacity-100",
);

/**
 * Theme and language side by side on one line, five equal tiles without captions (each switch and tile has a name). They are menu
 * radio items, so arrows reach each choice and the menu stays open to show it.
 */
export function PreferencesRow() {
  return (
    <div className="grid grid-cols-[3fr_2fr] gap-1.5">
      <ThemeSwitch />
      <LanguageSwitch />
    </div>
  );
}

function ThemeSwitch() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenuRadioGroup aria-label={t("theme.title")} value={theme} onValueChange={(v) => setTheme(v as Theme)} className={TRACK}>
      <SegmentedIndicator />
      {THEMES.map(([value, Icon]) => (
        <DropdownMenuPrimitive.RadioItem
          key={value}
          value={value}
          aria-label={t(`theme.${value}`)}
          title={t(`theme.${value}`)}
          onSelect={(e) => e.preventDefault()}
          className={ICON_TILE}
        >
          <Icon aria-hidden="true" />
        </DropdownMenuPrimitive.RadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

function LanguageSwitch() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  return (
    <DropdownMenuRadioGroup aria-label={t("language.title")} value={locale} onValueChange={(value) => setLocale(value as Locale)} className={TRACK}>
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
  );
}
