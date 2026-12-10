import { createContext, Fragment, use, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { getLocale, setLocale, subscribeLocale, TRANSLATORS, type Locale, type MessageKey, type Translate } from "./core";

interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Translate;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const value = useMemo<I18nValue>(() => ({ locale, setLocale, t: TRANSLATORS[locale] }), [locale]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

function useI18n(): I18nValue {
  const ctx = use(I18nContext);
  if (!ctx) throw new Error("useT and useLocale must be used inside I18nProvider");
  return ctx;
}

/** `t("common.cancel")`, `t("key", { name })`, `t.plural("key", count)`. Re-renders when the language changes. */
export function useT(): Translate {
  return useI18n().t;
}

/** For messages with inline elements: "Run {command} first" with `{ command: <code>…</code> }`. */
export function useRich(): (key: MessageKey, slots: Record<string, ReactNode>) => ReactNode {
  const t = useT();
  return (key, slots) =>
    t(key)
      .split(/(\{\w+\})/)
      .map((part, i) => {
        const slot = slots[part.slice(1, -1)];
        return part.startsWith("{") && slot !== undefined ? <Fragment key={i}>{slot}</Fragment> : part;
      });
}

export function useLocale(): { locale: Locale; setLocale: (locale: Locale) => void } {
  const { locale, setLocale: set } = useI18n();
  return { locale, setLocale: set };
}
