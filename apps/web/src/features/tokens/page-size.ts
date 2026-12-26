import { readStored } from "@diversify/shared";

/** How many tokens a page can show. The last one is the API's own limit. */
export const PAGE_SIZES: readonly number[] = [50, 100, 250, 500];
export const DEFAULT_PAGE_SIZE = 50;
const STORAGE_KEY = "diversify-token-page-size";

/** A size written somewhere (URL, storage), or undefined when it is not one of the choices. */
export const toPageSize = (value: string | null): number | undefined => (PAGE_SIZES.includes(Number(value)) ? Number(value) : undefined);

/** The size chosen last time in this browser. */
export function rememberedPageSize(): number {
  try {
    return toPageSize(readStored(localStorage, STORAGE_KEY)) ?? DEFAULT_PAGE_SIZE;
  } catch {
    return DEFAULT_PAGE_SIZE;
  }
}

export function rememberPageSize(size: number): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(size));
  } catch {
    // Storage can be blocked: the size still holds through the URL.
  }
}

/**
 * The size a view shows. The URL wins. A link that names a page and no size was made with the default, so it opens the same
 * rows for anyone; only a first page without either takes what was chosen last.
 */
export function pageSizeOf(params: URLSearchParams, remembered: number): number {
  return toPageSize(params.get("size")) ?? (Number(params.get("page")) > 0 ? DEFAULT_PAGE_SIZE : remembered);
}

/**
 * The query string turned to a page (0-based) of a size. Page and size travel together, so the address alone says which rows; a first
 * page without a size takes the `remembered` one, so another size is written there.
 */
export function withPage(params: URLSearchParams, page: number, size: number, remembered = size): URLSearchParams {
  const next = new URLSearchParams(params);
  if (page > 0) next.set("page", String(page));
  else next.delete("page");
  if (size !== DEFAULT_PAGE_SIZE || (page === 0 && size !== remembered)) next.set("size", String(size));
  else next.delete("size");
  return next;
}
