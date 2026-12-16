import { LanguagesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LOCALE_NAME, LOCALES, useLocale, useT } from "@/lib/i18n";

/**
 * One tap to the other language on the screens before the app opens; it names the language it switches to, in that
 * language. Inside the app the same switch is a row of the account menu.
 */
export function LanguageToggle() {
  const { locale, setLocale } = useLocale();
  const t = useT();
  const target = LOCALES.find((l) => l !== locale) ?? locale;
  return (
    <Button variant="ghost" size="lg" aria-label={t("account.switchLanguage", { name: LOCALE_NAME[target] })} onClick={() => setLocale(target)}>
      <LanguagesIcon data-icon="inline-start" aria-hidden="true" />
      <span lang={target}>{LOCALE_NAME[target]}</span>
    </Button>
  );
}
