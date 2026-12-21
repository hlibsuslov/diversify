/** iPadOS calls itself a Mac, but a Mac has no touch screen. */
export const isPhone = (nav: Pick<Navigator, "userAgent" | "maxTouchPoints">) =>
  /Android|iPhone|iPad|iPod/i.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);

/**
 * Links that open the panel in a wallet app's own browser, where the wallet can sign (checked 2026-12-21:
 * docs.metamask.com "Use deeplinks", docs.phantom.com "Browse"). MetaMask takes an address without its scheme and opens it over
 * https, so a plain-http panel has no such link. The page's hash is left out: it can hold the setup code, and without the app
 * installed these links open the wallet's website.
 */
export function walletAppLinks(location: Pick<Location, "protocol" | "host" | "origin" | "pathname">): { metamask: string; phantom: string } | null {
  if (location.protocol !== "https:") return null;
  const path = location.pathname === "/" ? "" : location.pathname;
  return {
    metamask: `https://link.metamask.io/dapp/${location.host}${path}`,
    phantom: `https://phantom.com/ul/browse/${encodeURIComponent(location.origin + path)}?ref=${encodeURIComponent(location.origin)}`,
  };
}
