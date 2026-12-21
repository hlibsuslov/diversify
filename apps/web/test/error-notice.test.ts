/**
 * How a failure reads in the panel: an icon per family, a plain title with the code kept out of the row, repeats once with a
 * count, and every fix pointing at a page that exists.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { ERROR_CODES, ERROR_FIX_PATH, ErrorFamily, ErrorFix, errorCodeInfo } from "@diversify/shared";
import { FAMILY_ICON } from "../src/features/help/error-look.ts";
import { ErrorGroups, ErrorNotice, nextOf } from "../src/features/help/error-notice.tsx";
import { I18nProvider } from "../src/lib/i18n/provider.tsx";

const render = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nProvider, null, node)));

describe("error look", () => {
  it("has an icon for every family and a page for every fix", () => {
    for (const family of ErrorFamily.options) expect(FAMILY_ICON[family], family).toBeDefined();
    for (const fix of ErrorFix.options) expect(ERROR_FIX_PATH[fix], fix).toMatch(/^\/(settings|strategies|wallets)/);
    for (const c of ERROR_CODES) if (c.fixIn) expect(ERROR_FIX_PATH[c.fixIn], c.code).toBeDefined();
  });
});

describe("ErrorNotice", () => {
  it("shows the plain title, not the code, and marks the code for tests and links", () => {
    const html = render(createElement(ErrorNotice, { code: "DVF-BUY-001", details: ["Jupiter quote failed (HTTP 400): No routes found"] }));
    expect(html).toContain("No route for this token");
    expect(html).toContain('data-code="DVF-BUY-001"');
    expect(html).not.toContain(">DVF-BUY-001<");
    expect(html).not.toContain("No routes found");
  });

  it("an error no rule knows shows its own words instead of 'Unrecognised error'", () => {
    const html = render(createElement(ErrorNotice, { code: null, details: ["boom at the venue"] }));
    expect(html).toContain("boom at the venue");
    expect(html).not.toContain("Unrecognised error");
  });

  it("the block variant adds the one-line cause; the icon variant keeps the title for screen readers only", () => {
    expect(render(createElement(ErrorNotice, { code: "DVF-RPC-001", variant: "block" }))).toContain("rate limiting requests");
    const icon = render(createElement(ErrorNotice, { code: "DVF-RPC-001", variant: "icon" }));
    expect(icon).toContain('aria-label="Network node is busy"');
    expect(icon).not.toContain(">Network node is busy<");
  });
});

describe("ErrorGroups", () => {
  it("shows a repeated failure once, with its count and chains; past the limit, how many more", () => {
    const html = render(
      createElement(ErrorGroups, {
        limit: 2,
        items: [
          { code: "DVF-BUY-001", chain: "solana" },
          { code: "DVF-BUY-001", chain: "bsc" },
          { code: "DVF-BUY-001", chain: "solana" },
          { code: "DVF-RPC-001", chain: "solana" },
          { code: "DVF-FND-002", chain: "ethereum" },
        ],
      }),
    );
    expect(html.match(/No route for this token/g)).toHaveLength(1);
    expect(html).toContain("×3");
    expect(html).toContain("Solana, BNB Chain");
    expect(html).toContain("+1 more");
    expect(html).not.toContain("No coin for network fees");
  });

  it("renders nothing without a coded failure", () => {
    expect(render(createElement(ErrorGroups, { items: [{ code: null }] }))).toBe("");
  });
});

describe("what comes next", () => {
  it("follows the catalog's own word, not the engine's retry flag; an ended attempt that would retry has stopped", () => {
    const next = (code: string, over = false) => nextOf(errorCodeInfo(code).next, over);
    expect(next("DVF-TX-001")).toBe("needs_you");
    expect(next("DVF-FND-002")).toBe("needs_you");
    expect(next("DVF-GEN-000")).not.toBe("retries");
    expect(next("DVF-BUY-001")).toBe("retries");
    expect(next("DVF-RPC-001", true)).toBe("stopped");
    expect(next("DVF-TX-001", true)).toBe("needs_you");
    expect(next("DVF-BUY-015")).toBe("stopped");
  });

  it("a group says stopped only when every attempt behind it has ended", () => {
    const busy = (html: string) => html.match(/data-next="([a-z_]+)"/g);
    const html = render(
      createElement(ErrorGroups, {
        items: [
          { code: "DVF-RPC-001", over: true },
          { code: "DVF-RPC-001", over: false },
          { code: "DVF-PRV-002", over: true },
        ],
      }),
    );
    expect(busy(html)).toEqual(['data-next="retries"', 'data-next="stopped"']);
  });
});
