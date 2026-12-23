import { vi } from "vitest";

/**
 * The request pacer of the token providers takes no time, for files whose provider answers are stubbed and are not about the rate:
 * the xStocks price reads alone otherwise wait 0.1 s each. Imported first: a provider makes its pacer when it loads.
 */
vi.mock("../src/tokens/providers/http.ts", async (original) => ({
  ...(await original<typeof import("../src/tokens/providers/http.ts")>()),
  createPacer: () => async () => undefined,
}));
