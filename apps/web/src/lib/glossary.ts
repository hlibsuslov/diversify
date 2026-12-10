import type { en } from "@/lib/i18n/en";

/** Terms with a plain-language definition; the text lives in the dictionaries under `glossary.*`. */
export type GlossaryTerm = keyof typeof en.glossary;
