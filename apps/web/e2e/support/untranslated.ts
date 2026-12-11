import type { Page } from "@playwright/test";
import { MESSAGE_KEYS } from "./i18n.ts";

const NAMESPACES = new Set([...MESSAGE_KEYS].map((key) => key.split(".")[0]));
/** Shaped like a dictionary key: three or more dotted identifiers ("wallets.card.withdraw"). */
const KEY_SHAPE = /\b[a-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*){2,}\b/g;

/**
 * Dictionary keys shown instead of their text. The panel prints the key when a language has no message for it, so a
 * key on screen means a missing translation. Looks at the text of the page and at the attributes people hear or see
 * (aria-label, title, placeholder, alt). Host names like rpc.example.org have the same shape, so only matches that
 * start with one of the dictionary's top-level names count.
 */
export async function untranslatedKeys(page: Page): Promise<string[]> {
  const texts = await page.evaluate(() => {
    // Text node by text node, so a key cannot run into the words around it.
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) out.push(node.nodeValue ?? "");
    for (const el of document.querySelectorAll("[aria-label], [title], [placeholder], [alt]"))
      for (const name of ["aria-label", "title", "placeholder", "alt"]) {
        const value = el.getAttribute(name);
        if (value) out.push(value);
      }
    return out;
  });
  const found = texts.flatMap((text) => text.match(KEY_SHAPE) ?? []).filter((m) => MESSAGE_KEYS.has(m) || NAMESPACES.has(m.split(".")[0]!));
  return [...new Set(found)];
}
