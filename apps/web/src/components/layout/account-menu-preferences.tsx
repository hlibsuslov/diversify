import { useId } from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { DropdownMenuItem, DropdownMenuRadioGroup } from "@/components/ui/dropdown-menu";
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const THEMES = [
  ["light", SunIcon],
  ["dark", MoonIcon],
  ["system", MonitorIcon],
] as const;

/** The segmented look of SegmentedControl (stage 01), for menu radio items whose chosen state is `checked`. */
const TRACK = "flex shrink-0 gap-0.5 rounded-lg border bg-muted p-[3px] dark:bg-input/30";
const TILE =
  "grid h-8 min-w-9 place-items-center rounded-md px-2 text-muted-foreground transition-[color,background-color,box-shadow] outline-hidden select-none";
const CHOSEN = "bg-background text-foreground shadow-[0_0_0_1px_var(--border),0_1px_2px_rgb(0_0_0/0.08)] dark:bg-accent";
const CHECKED =
  "data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-[0_0_0_1px_var(--border),0_1px_2px_rgb(0_0_0/0.08)] dark:data-[state=checked]:bg-accent";

/** Theme row: a label and three icon tiles (menu radio items), so arrows reach each choice and the menu stays open to show it. */
export function ThemeRow() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const label = useId();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 px-2.5">
      <span id={label} className="text-sm">
        {t("theme.title")}
      </span>
      <DropdownMenuRadioGroup aria-labelledby={label} value={theme} onValueChange={(v) => setTheme(v as Theme)} className={TRACK}>
        {THEMES.map(([value, Icon]) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            aria-label={t(`theme.${value}`)}
            title={t(`theme.${value}`)}
            onSelect={(e) => e.preventDefault()}
            className={cn(TILE, CHECKED, "hover:text-foreground focus:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50")}
          >
            <Icon className="size-4" aria-hidden="true" />
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}

/**
 * Language row: one tap switches to the other language. The pill shows both codes with the current one raised; the item
 * is named after the target ("Switch language to Українська"). The menu stays open, now in the new language.
 */
export function LanguageRow() {
  const t = useT();
  const { locale, setLocale } = useLocale();
  const target = LOCALES.find((l) => l !== locale) ?? locale;
  return (
    <DropdownMenuItem
      aria-label={t("account.switchLanguage", { name: LOCALE_NAME[target] })}
      title={LOCALE_NAME[target]}
      onSelect={(e) => {
        e.preventDefault();
        setLocale(target);
      }}
      className="min-h-11 justify-between gap-3 px-2.5"
    >
      <span>{t("language.title")}</span>
      <span className={TRACK} aria-hidden="true">
        {LOCALES.map((l) => (
          <span key={l} lang={l} className={cn(TILE, "text-xs font-semibold", l === locale && CHOSEN)}>
            {LOCALE_CODE[l]}
          </span>
        ))}
      </span>
    </DropdownMenuItem>
  );
}
