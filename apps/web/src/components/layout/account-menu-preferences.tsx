import { useId } from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { DropdownMenuRadioGroup } from "@/components/ui/dropdown-menu";
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

const ROW = "flex items-center justify-between gap-2 text-base";
const TRACK = "flex shrink-0 rounded-xl bg-foreground/5 p-0.5";
const TILE =
  "grid h-9 min-w-11 place-items-center rounded-[10px] border border-transparent px-2 text-sm font-medium text-muted-foreground outline-hidden select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=checked]:border-foreground/40 data-[state=checked]:bg-foreground/8 data-[state=checked]:text-foreground";

/** Theme row: a label and three icon tiles (menu radio items), so arrows reach each choice and the menu stays open to show it. */
export function ThemeRow() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const label = useId();
  return (
    <div className={ROW}>
      <span id={label}>{t("theme.title")}</span>
      <DropdownMenuRadioGroup aria-labelledby={label} value={theme} onValueChange={(v) => setTheme(v as Theme)} className={TRACK}>
        {THEMES.map(([value, Icon]) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            aria-label={t(`theme.${value}`)}
            title={t(`theme.${value}`)}
            onSelect={(e) => e.preventDefault()}
            className={TILE}
          >
            <Icon className="size-5" aria-hidden="true" />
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
      <DropdownMenuRadioGroup aria-labelledby={label} value={locale} onValueChange={(value) => setLocale(value as Locale)} className={`${TRACK} *:min-w-12`}>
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
