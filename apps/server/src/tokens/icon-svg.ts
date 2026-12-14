import { tickerInitials } from "@diversify/shared";

/**
 * The icon the server draws when no trusted source has a logo for a token: the ticker's first letters on a neutral disc.
 * Built from one fixed template; the only variable part is the initials, which are reduced to ASCII letters and digits and
 * escaped on top of that, so nothing a token list says can reach the markup.
 *
 * One mid-grey disc with near-white text reads on a light and on a dark page alike, which a theme-dependent `<style>` could not
 * do: an SVG used as an image follows the operating system's colour scheme, not the panel's.
 */
const BACKGROUND = "#71717a";
const FOREGROUND = "#fafafa";

const XML_ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);

export function generatedIconSvg(ticker: string): Buffer {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">` +
      `<circle cx="24" cy="24" r="24" fill="${BACKGROUND}"/>` +
      `<text x="24" y="30" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="17" font-weight="600" fill="${FOREGROUND}">${escapeXml(tickerInitials(ticker))}</text>` +
      `</svg>`,
  );
}
