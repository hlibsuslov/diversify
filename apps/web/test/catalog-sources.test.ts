import type { ProviderStatus } from "@diversify/shared";
import { beforeAll, expect, it } from "vitest";
import { sourceText } from "../src/components/common/catalog-sources.tsx";
import { TRANSLATORS } from "../src/lib/i18n/core.ts";
import { loadServerTexts } from "../src/lib/i18n/server-text/index.ts";

const t = TRANSLATORS.en;
const source = (over: Partial<ProviderStatus>): ProviderStatus => ({
  id: "xstocks",
  kind: "catalog",
  label: "xStocks",
  configured: true,
  state: "healthy",
  consecutiveFailures: 0,
  lastError: null,
  lastSuccessAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  openUntil: null,
  ...over,
});
beforeAll(() => loadServerTexts());

it("an old list says since when and why; a fresh one, or one still on its first way, says nothing", () => {
  expect(sourceText(source({ lastSuccessAt: new Date().toISOString(), consecutiveFailures: 1 }), t)).toBeNull();
  expect(sourceText(source({ state: "degraded", lastSuccessAt: null }), t)).toBeNull();
  expect(sourceText(source({ state: "degraded", consecutiveFailures: 4, lastError: "the list has only 50 of 60 known tokens" }), t)).toBe(
    "The xStocks list is old: read 3d ago · the list has only 50 of 60 known tokens",
  );
  expect(sourceText(source({ state: "degraded", lastSuccessAt: null, consecutiveFailures: 2 }), t)).toBe("The xStocks list hasn't been read yet");
});
