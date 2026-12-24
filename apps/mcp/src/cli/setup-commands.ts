import { createHash } from "node:crypto";
import {
  Basket,
  BasketItem,
  basketsOf,
  canonical,
  editableOf,
  planSetup,
  plainName,
  PricingPolicy,
  SetupFile,
  setupOf,
  setupTokens,
  Strategy,
  symbolNotes,
  type ChainKey,
  type SetupPlan,
  type SetupState,
  type SetupStep,
} from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";
import { defineTool, READ_ONLY, ToolError, type AssetResolver } from "../toolkit.ts";
import { consentFor, type Consent } from "./consent.ts";
import { EXIT, jsonText } from "./exit.ts";
import { commandOf } from "./names.ts";
import type { Command } from "./owner-commands.ts";
import { changeLines, shown } from "./preview.ts";

/**
 * A setup as a file (docs/design/cli.md): `export-setup` writes it, `plan` says what it would change, `apply` (apply.ts) changes it.
 * The format and the comparison are packages/shared/src/setup.ts.
 */

export async function readSetup(api: DiversifyClient): Promise<SetupState> {
  const [baskets, strategies, settings] = await Promise.all([
    api.get("/api/baskets", z.array(Basket)),
    api.get("/api/strategies", z.array(Strategy)),
    api.get("/api/settings", z.object({ defaultPricingPolicy: PricingPolicy.optional() })),
  ]);
  return { baskets, strategies, defaultPricingPolicy: settings.defaultPricingPolicy };
}

/** The resolver asks for 25 tokens at most in one go, so that a list does not flood the engine; a file names them all. */
async function symbolsOf(
  refs: readonly { chain: ChainKey; asset: string }[],
  resolve: AssetResolver,
): Promise<(chain: ChainKey, token: string) => string | null> {
  let find: Awaited<ReturnType<AssetResolver>> = () => null;
  for (let i = 0; i < refs.length; i += 20) find = await resolve(refs.slice(i, i + 20));
  // Marked as somebody else's text for a model; here it is a field of its own.
  return (chain, token) => find(chain, token)?.symbol.replace(/^«|»$/g, "") ?? null;
}

/** The tool that makes a step: the same one the single command runs. */
export const toolOf = (s: Pick<SetupStep, "action" | "kind">): string =>
  s.action === "switch_on" || s.action === "switch_off" ? "set_strategy_enabled" : `${s.action}_${s.kind}`;
export const consentOf = (s: SetupStep): Consent =>
  consentFor({ name: toolOf(s), annotations: {} }, s.kind === "strategy" && s.action.startsWith("switch") ? { enabled: s.action === "switch_on" } : {});

export interface Planned extends SetupPlan {
  /** Says that this plan, made from this state, is meant; a change on either side gives another one. */
  hash: string;
}

/** The plan for a file, or a refusal that names every place where the file can't be followed. */
export function plannedFor(file: SetupFile, state: SetupState): Planned {
  const plan = planSetup(file, state);
  if (plan.problems.length > 0)
    throw new ToolError(
      `The file can't be applied: ${plan.problems.map((p) => `${p.path}: ${p.message}`).join("; ")}.`,
      "Nothing was changed. Correct the file, or the names on the engine, and plan again.",
    );
  const touched = [
    ...state.baskets.filter((b) => plan.steps.some((s) => s.id === b.id)).map((b) => editableOf("basket", b)),
    ...state.strategies.filter((x) => plan.steps.some((s) => s.id === x.id)).map((x) => editableOf("strategy", x)),
    // Switched on, a strategy buys its baskets: what is in them belongs to what is agreed to.
    ...state.baskets.filter((b) => boughtFrom(file, plan.steps).has(plainName(b.name))).map((b) => editableOf("basket", b)),
  ];
  const hash = createHash("sha256")
    .update(canonical([plan.steps, touched]))
    .digest("hex")
    .slice(0, 16);
  return { ...plan, hash };
}

const boughtFrom = (file: SetupFile, steps: readonly SetupStep[]): Set<string> =>
  new Set(
    file.strategies
      .filter((x) => steps.some((s) => s.kind === "strategy" && plainName(s.name) === plainName(x.name)))
      .flatMap((x) => basketsOf(x.allocation).map(plainName)),
  );

const VERB = { create: "create", update: "update", switch_on: "switch on", switch_off: "switch off" } as const;
export const stepTitle = (s: Pick<SetupStep, "action" | "kind" | "name">): string => `${VERB[s.action]} ${s.kind} "${safeText(s.name)}"`;

function stepLines(s: SetupStep): string[] {
  const asks = consentOf(s) === "none" ? "" : "  (needs consent)";
  if (s.action === "switch_on" || s.action === "switch_off") return [`${stepTitle(s)}${asks}`];
  const lines = s.changes.filter((c) => s.action === "update" || c.field !== "name");
  const text = (c: SetupStep["changes"][number]) =>
    s.action === "update" ? changeLines(c) : c.field === "items" ? itemLines(c.to) : [`${c.field}: ${shown(c.to)}`];
  return [`${stepTitle(s)}${asks}`, ...lines.flatMap(text).map((l) => `  ${l}`)];
}
const itemsIn = (v: unknown): BasketItem[] => BasketItem.array().safeParse(v).data ?? [];
const itemLines = (v: unknown): string[] => [
  "items:",
  ...itemsIn(v).map((i) => {
    const more = i.alternatives?.length ? `, or ${i.alternatives.join(", ")}` : "";
    return `  ${i.token}${i.chain ? ` on ${i.chain}` : ""}: ${i.weightBps / 100}%${more}`;
  }),
];

export const aside = (p: Pick<SetupPlan, "notInFile" | "notes">): string[] => [
  ...(p.notInFile.length > 0 ? [`Not in the file, left as it is: ${p.notInFile.map((r) => `${r.kind} "${safeText(r.name)}"`).join(", ")}`] : []),
  ...p.notes.map((n) => `Note: ${safeText(n, 400)}`),
];

/** The plan for a reader: what the file calls a token stands behind its address, as the engine knows it. */
export async function planText(p: Planned, file: SetupFile, state: SetupState, resolve: AssetResolver): Promise<string> {
  if (p.steps.length === 0) return ["No change: the engine is as the file says.", ...aside(p)].join("\n");
  const tokens = p.steps
    .filter((s) => s.kind === "basket")
    .flatMap((s) => {
      const chain = file.baskets.find((b) => plainName(b.name) === plainName(s.name))!.chain;
      const was = state.baskets.find((b) => b.id === s.id)?.chain ?? chain;
      return s.changes
        .filter((c) => c.field === "items")
        .flatMap((c) => [...itemsIn(c.from).map((i) => [i, was] as const), ...itemsIn(c.to).map((i) => [i, chain] as const)])
        .flatMap(([i, home]) => [i.token, ...(i.alternatives ?? [])].map((asset) => ({ chain: i.chain ?? home, asset })));
    })
    .filter((t) => t.asset !== "cash");
  const symbolOf = await symbolsOf(tokens, resolve);
  const named = new Map(tokens.map((t) => [t.asset, symbolOf(t.chain, t.asset)]));
  const label = (line: string) => line.replace(/[0-9A-Za-z]{20,}/g, (a) => (named.get(a) ? `${a} (${named.get(a)})` : a));
  return [
    `${p.steps.length} ${p.steps.length === 1 ? "change" : "changes"}, in this order:`,
    ...p.steps.flatMap((s) => stepLines(s).map((l) => `  ${label(l)}`)),
    ...aside(p),
    `Plan ${p.hash}. To make exactly this: diversify apply <file> --plan-hash ${p.hash}`,
  ].join("\n");
}

export const planData = (p: Planned): Record<string, unknown> => ({
  changes: p.steps.length,
  planHash: p.hash,
  steps: p.steps.map((s) => ({ ...s, command: commandOf(toolOf(s)), consent: consentOf(s) })),
  unchanged: p.unchanged,
  notInFile: p.notInFile,
  notes: p.notes,
});

/** `plan setup.json`, `plan -`: the file, without its option. */
export function fileWords(words: readonly string[]): string[] {
  const [first, ...rest] = words;
  if (first === undefined || (first.startsWith("-") && first !== "-")) return [...words];
  return ["--setup", first === "-" || first.startsWith("@") ? first : `@${first}`, ...rest];
}
/** `export-setup --file setup.json`: what every command calls --out. */
export const outWords = (words: readonly string[]): string[] => words.map((w) => w.replace(/^--file(?==|$)/, "--out"));

export const setupField = SetupFile.describe("The setup: a file (diversify plan setup.json), or - for stdin.");

export function setupCommands(): Command[] {
  return [
    defineTool({
      name: "export_setup",
      title: "Write the baskets and strategies as a file",
      description:
        "Every basket and every open strategy as one JSON document to read, edit, keep in version control and apply again with plan and apply: diversify export-setup > setup.json, or --file setup.json for a new file. Things are named, tokens are chain and address with the symbol for the reader; no ids, secrets or balances.",
      inputSchema: {},
      annotations: READ_ONLY,
      forPeople: true,
      async run(_args, { api, resolveAssets }) {
        const state = await readSetup(api);
        const tokens = setupTokens(setupOf(state, () => null).file).filter((t) => t.token !== "cash");
        const paid = state.strategies.flatMap((s) => s.triggerAssets.filter((a) => a !== "*").map((asset) => ({ chain: s.chain, asset })));
        const symbols = await symbolsOf([...tokens.map((t) => ({ chain: t.chain, asset: t.token })), ...paid], resolveAssets);
        const { file, problems } = setupOf(state, symbols);
        if (problems.length > 0)
          throw new ToolError(
            `Names tell things apart in the file, and these don't: ${problems.map((p) => `"${safeText(p.path)}": ${p.message}`).join("; ")}.`,
            "diversify update-basket and update-strategy take --name.",
          );
        return { text: jsonText(file, 2), data: file as unknown as Record<string, unknown> };
      },
    }),
    {
      ...defineTool({
        name: "plan",
        title: "What a setup file would change",
        description:
          "Compares a setup file (export-setup) with the engine and says what apply would change, step by step: diversify plan setup.json. Changes nothing. Exit code 0: nothing would change; 1: something would. What the file does not name is left alone and listed.",
        inputSchema: { setup: setupField },
        annotations: READ_ONLY,
        forPeople: true,
        async run({ setup }, { api, resolveAssets }) {
          const state = await readSetup(api);
          const plan = plannedFor(setup, state);
          const said = setupTokens(setup).filter((t) => t.symbol !== undefined && t.token !== "cash");
          const symbols = await symbolsOf(
            said.map((t) => ({ chain: t.chain, asset: t.token })),
            resolveAssets,
          );
          plan.notes.push(...symbolNotes(setup, symbols));
          return { text: await planText(plan, setup, state, resolveAssets), data: planData(plan) };
        },
      }),
      exit: (data) => (data.changes === 0 ? EXIT.ok : EXIT.failed),
    },
  ];
}
