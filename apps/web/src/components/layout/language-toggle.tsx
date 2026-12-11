import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LOCALE_CODE, LOCALE_NAME, LOCALES, useLocale, useT, type Locale } from "@/lib/i18n";

/** EN / UK switch for the screens before the app opens (inside the app it lives in the account menu). */
export function LanguageToggle() {
  const { locale, setLocale } = useLocale();
  const t = useT();
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      value={locale}
      aria-label={t("language.label")}
      onValueChange={(next) => next && setLocale(next as Locale)}
    >
      {LOCALES.map((l) => (
        <ToggleGroupItem
          key={l}
          value={l}
          lang={l}
          aria-label={LOCALE_NAME[l]}
          title={LOCALE_NAME[l]}
          className="px-2.5 text-xs font-semibold dark:data-[state=on]:text-link"
        >
          {LOCALE_CODE[l]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
