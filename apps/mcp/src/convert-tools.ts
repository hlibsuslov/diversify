import { z } from "zod";
import { ConvertPreview, ConvertRecipient, type ConvertLeg } from "@diversify/shared";
import { untrusted, usd } from "./format.ts";
import { READ_ONLY, assetField, defineTool, idField, type Tool } from "./toolkit.ts";

/**
 * Convert and send, for agents: read-only. An agent may preview what turning selected balances into one asset (delivered to a
 * recipient) would do: the quote, price impact, fees and the engine's own checks per input, and whether the recipient can receive.
 * Executing it moves money off a wallet: the owner does it, from the panel, with the plan this preview shows.
 */

function legText(l: ConvertLeg, target: string): string {
  const name = l.symbol ? untrusted(l.symbol, 24) : l.asset;
  const head = `- ${l.action === "send" ? "send as it is" : "convert"} ${name}: ${l.amount} base units (${usd(l.usdValue)}), ${l.free} free`;
  const parts: string[] = [];
  if (l.receives) parts.push(`${l.action === "send" ? "receives" : "yields about"} ${l.receives} base units of ${target}`);
  if (l.quote)
    parts.push(`at least ${l.quote.minOut} (${l.quote.dex}${l.quote.priceImpactBps !== null ? `, impact ${(l.quote.priceImpactBps / 100).toFixed(2)}%` : ""})`);
  if (l.feeUsd !== null) parts.push(`fees ${usd(l.feeUsd)}${l.feePct !== null ? ` (${l.feePct}%)` : ""}`);
  if (l.referenceDeviationPct !== null) parts.push(`${l.referenceDeviationPct > 0 ? "+" : ""}${l.referenceDeviationPct}% against the share price`);
  const verdict = l.check.ok ? "passes the checks" : `REFUSED ${l.check.code}: ${untrusted(l.check.reason ?? "", 200)}`;
  const warnings = l.warnings.length ? ` Warnings: ${l.warnings.map((w) => untrusted(w, 160)).join("; ")}.` : "";
  return `${head}${parts.length ? `; ${parts.join("; ")}` : ""}; ${verdict}.${warnings}`;
}

export function convertPreviewText(p: z.infer<typeof ConvertPreview>): string {
  const target = p.target.symbol ? untrusted(p.target.symbol, 24) : p.target.asset;
  const r = p.recipient;
  const where =
    r.kind === "self"
      ? "stays on the wallet"
      : `${r.kind === "primary" ? "the primary wallet" : r.kind === "own_wallet" ? "your wallet" : r.kind === "address_book" ? "an address-book address" : "a NEW address (needs the master password)"} ${r.label ? `${untrusted(r.label, 40)} ` : ""}${r.address}, delivery ${r.delivery}`;
  const lines = [
    `Convert into ${target} on ${p.chain}, mode ${p.mode.toUpperCase()}${p.signs ? " (buys are signed)" : " (paper: nothing is signed)"}; ${where}.`,
    `Ready to execute: ${p.ready ? "yes" : "NO"}.`,
    ...p.blockers.map((b) => `- blocker ${b.code}: ${untrusted(b.message, 200)}. Next: ${b.nextAction}`),
    ...p.legs.map((l) => legText(l, target)),
    `Totals: in ${usd(p.totals.inputUsd)}, out about ${usd(p.totals.receivesUsd)}, network fees ${usd(p.totals.feesUsd)}${r.accountRentNative && r.accountRentNative !== "0" ? `, recipient's token account rent ${r.accountRentNative} base units (${usd(r.accountRentUsd)}, refundable)` : ""}.`,
    `Recipient can receive: ${r.canReceive.ok ? "yes" : `NO (${r.canReceive.code}: ${untrusted(r.canReceive.reason ?? "", 200)})`}.`,
    ...r.warnings.map((w) => `Note: ${untrusted(w, 200)}`),
  ];
  lines.push(
    p.ready
      ? "Nothing was started. Executing this moves money off the wallet: only the owner does it, from the panel (Wallets, Convert and send), by confirming this plan within its expiry."
      : "Not executable as it is: refused inputs stay refused until they are left out (or fixed), blockers have to clear. Preview again afterwards.",
  );
  return lines.join("\n");
}

export function convertReadTools(): Tool[] {
  return [
    defineTool({
      name: "preview_convert",
      title: "Preview converting balances into one asset and sending it",
      description:
        "Read-only plan of converting SELECTED free balances of a wallet (or, with strategyId, what closing a strategy would release from its pot) into ONE asset, delivered to a recipient: the wallet itself, the primary wallet, another of the owner's wallets (wallet), or an address (address-book, or a new one that only the owner can confirm with the master password). Per input: the quote, price impact, the slippage floor, network fees (the transfer to the recipient included), the reference deviation of a tokenized stock, and the executor's own checks (refused inputs stay refused until left out). Also whether the recipient can receive (Solana opens a token account: rent paid by the wallet) and the wallet's coin covers it. Nothing moves and nothing is executed: only the owner executes it in the panel. Inputs are chosen one by one; nothing already bought is converted unless you list it. Use get_wallet_balances / list_wallet_residuals for what is free.",
      inputSchema: {
        walletId: idField("Wallet"),
        asset: assetField("The asset everything is converted into"),
        to: ConvertRecipient.describe(
          'Where it goes: {kind:"self"} (stays on the wallet), {kind:"primary"} (the chain\'s primary wallet), {kind:"wallet", walletId} (another wallet of the owner) or {kind:"address", address}.',
        ),
        inputs: z
          .array(
            z.object({
              asset: assetField("An input"),
              amount: z
                .string()
                .regex(/^(\d+|max)$/)
                .describe('Base units of the input, or "max" for everything of it that is free (the chain\'s coin: less its gas reserve).'),
            }),
          )
          .min(1)
          .max(25),
        strategyId: idField("Strategy")
          .optional()
          .describe("Preview what closing this strategy would release from its pot instead of the wallet's free balances."),
        slippageBps: z.number().int().min(1).max(500).optional().describe("Slippage tolerance in basis points (default 100)."),
        maxImpactBps: z.number().int().min(10).max(1000).optional().describe("Refuse an input whose price impact is above this (default 500)."),
        maxFeePct: z.number().min(0.1).max(20).optional().describe("Refuse an input whose network fees are above this share of its value (default 2)."),
      },
      annotations: READ_ONLY,
      async run(args, { api }) {
        const p = await api.post("/api/convert/preview", args, ConvertPreview, { timeoutMs: 120_000 });
        // The confirmation (bounds and hash) is for the owner's panel: an agent can't execute, so it isn't handed one.
        const { confirmation: _confirmation, ...plan } = p;
        return { text: convertPreviewText(p), data: { preview: plan, ready: p.ready } };
      },
    }),
  ];
}
