import { z } from "zod";
import { ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import {
  GUIDE,
  GUIDE_URI,
  LEGACY_GUIDE_URI,
  designStrategyText,
  diagnoseFailureText,
  rebalanceText,
  reviewLanesText,
  reviewPortfolioText,
  sendAssetsText,
} from "./guide.ts";

/** Registers the guide resource and the workflow prompts. */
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
      argsSchema: z.object({
        budgetPerDeposit: z.string().optional().describe('Amount to put to work per deposit, e.g. "10 USD".'),
        chains: z.string().optional().describe('Chains to use, e.g. "solana, bsc".'),
        goals: z.string().optional().describe('What the strategy should achieve, e.g. "slow accumulation of blue-chip crypto plus some US tech stocks".'),
      }),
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
      argsSchema: z.object({ focus: z.string().optional().describe('Optional focus, e.g. "fees" or "the Solana strategy".') }),
    },
    (args) => ({
      description: "Review the diversify setup",
      messages: [{ role: "user", content: { type: "text", text: reviewPortfolioText(args) } }],
    }),
  );

  server.registerPrompt(
    "diagnose_failure",
    {
      title: "Diagnose a failure",
      description: "Read-only: find a failed buy, batch or transfer, explain its error code and say what the owner should do.",
      argsSchema: z.object({
        code: z.string().optional().describe("An error code, e.g. DVF-BUY-001."),
        executionId: z.string().optional().describe("The execution, batch or transfer id that failed."),
      }),
    },
    (args) => ({
      description: "Diagnose a diversify failure",
      messages: [{ role: "user", content: { type: "text", text: diagnoseFailureText(args) } }],
    }),
  );

  server.registerPrompt(
    "rebalance",
    {
      title: "Rebalance a strategy",
      description: "Find how far a strategy's holdings are from their targets and propose the cheapest way back, for the owner to approve.",
      argsSchema: z.object({ strategyId: z.string().optional().describe("The strategy to rebalance.") }),
    },
    (args) => ({
      description: "Rebalance a diversify strategy",
      messages: [{ role: "user", content: { type: "text", text: rebalanceText(args) } }],
    }),
  );

  server.registerPrompt(
    "send_assets",
    {
      title: "Send an asset",
      description: "Send a free balance to one of the owner's wallets or an address-book address: preview, the owner's yes, send, follow. Needs a full key.",
      argsSchema: z.object({
        what: z.string().optional().describe('Asset and amount, e.g. "50 USDC on Solana".'),
        to: z.string().optional().describe('The recipient by its label, e.g. "Cold wallet".'),
      }),
    },
    (args) => ({
      description: "Send an asset with diversify",
      messages: [{ role: "user", content: { type: "text", text: sendAssetsText(args) } }],
    }),
  );

  server.registerPrompt(
    "review_lanes",
    {
      title: "Review a strategy's lanes",
      description: "Read-only review of a strategy spread over several chains: money waiting per lane, transfers, their cost and what is stuck.",
      argsSchema: z.object({ strategyId: z.string().optional().describe("The strategy to review.") }),
    },
    (args) => ({
      description: "Review a strategy's lanes",
      messages: [{ role: "user", content: { type: "text", text: reviewLanesText(args) } }],
    }),
  );
}
