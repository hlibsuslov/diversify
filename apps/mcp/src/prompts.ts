import { z } from "zod";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GUIDE, GUIDE_URI, LEGACY_GUIDE_URI, designStrategyText, reviewPortfolioText } from "./guide.ts";

/** Registers the guide resource and the two workflow prompts. */
export function registerPrompts(server: McpServer): void {
  server.registerResource(
    "guide",
    GUIDE_URI,
    {
      title: "diversify guide and safety model",
      description:
        "How to configure diversify safely: what a key can and cannot do, concepts, asset selection, sizing for small deposits and the approval workflow.",
      mimeType: "text/markdown",
    },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: GUIDE }] }),
  );
  // The former address answers too until 0.4.0. A template without a list callback is readable but absent from resources/list.
  server.registerResource(
    "guide-former-address",
    new ResourceTemplate(LEGACY_GUIDE_URI, { list: undefined }),
    { title: "Former address of the guide", description: `Same text as ${GUIDE_URI}; kept until 0.4.0.`, mimeType: "text/markdown" },
    async (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: GUIDE }] }),
  );

  server.registerPrompt(
    "design_strategy",
    {
      title: "Design a strategy",
      description:
        "Step-by-step plan to design a new auto-buy strategy: vet wallets, gas and tokens, build baskets, create the strategy disabled, verify it and ask for approval before enabling.",
      argsSchema: {
        budgetPerDeposit: z.string().optional().describe('Amount to put to work per deposit, e.g. "10 USD".'),
        chains: z.string().optional().describe('Chains to use, e.g. "solana, bsc".'),
        goals: z.string().optional().describe('What the strategy should achieve, e.g. "slow accumulation of blue-chip crypto plus some US tech stocks".'),
      },
    },
    (args) => ({
      description: "Design a new diversify strategy",
      messages: [{ role: "user", content: { type: "text", text: designStrategyText(args) } }],
    }),
  );

  server.registerPrompt(
    "review_portfolio",
    {
      title: "Review the portfolio",
      description:
        "Read-only review of wallets, gas, baskets, strategies, results, failures and token risk, ending with a prioritised list of fixes for the owner to approve.",
      argsSchema: { focus: z.string().optional().describe('Optional focus, e.g. "fees" or "the Solana strategy".') },
    },
    (args) => ({
      description: "Review the diversify setup",
      messages: [{ role: "user", content: { type: "text", text: reviewPortfolioText(args) } }],
    }),
  );
}
