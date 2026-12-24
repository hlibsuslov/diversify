import { z } from "zod";
import { type Allocation, type Basket, BasketInput, BasketItem, type Destination, type Strategy, StrategyInput } from "./api.ts";
import { ChainKey, normalizeAsset } from "./chains.ts";
import { type PricingPolicy, pricingPolicyOf, stockRulesWithPolicy } from "./pricing-policy.ts";

/**
 * A setup as a file: baskets and strategies as a document a person reads, keeps in version control and applies again
 * (docs/design/cli.md, "A setup as a file"). Things are named, never given by id; there is no secret and no balance in it. A field that is
 * left out stays as the engine has it. This file has the format and the comparison; reading and writing the engine is the caller's.
 */
export const SETUP_VERSION = 1;

/** Whole names, in any case and spacing: how a name is recognized everywhere in the CLI. */
export const plainName = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

const symbol = z.string().max(100).optional().describe("What the token is called, for the reader only: the address decides.");
const SetupToken = z.strictObject({ token: z.string().min(1), symbol });
export type SetupToken = z.infer<typeof SetupToken>;

const SetupItem = z.strictObject({
  token: BasketItem.shape.token,
  symbol,
  weightBps: BasketItem.shape.weightBps,
  chain: BasketItem.shape.chain,
  alternatives: z.array(SetupToken).optional(),
});
type SetupItem = z.infer<typeof SetupItem>;

const itemOf = (i: SetupItem): BasketItem => ({
  token: i.token,
  weightBps: i.weightBps,
  ...(i.chain && { chain: i.chain }),
  ...(i.alternatives?.length && { alternatives: i.alternatives.map((a) => a.token) }),
});

export const SetupBasket = z.strictObject({
  name: BasketInput.shape.name,
  chain: ChainKey,
  description: BasketInput.shape.description.removeDefault().optional(),
  sector: BasketInput.shape.sector.removeDefault().optional(),
  items: z.array(SetupItem).superRefine((items, ctx) => {
    // The engine's own rules for a list of tokens: weights to 100%, each token once.
    const checked = BasketInput.shape.items.safeParse(items.map(itemOf));
    for (const issue of checked.error?.issues ?? []) ctx.addIssue({ code: "custom", message: issue.message, path: [...issue.path] });
  }),
});
export type SetupBasket = z.infer<typeof SetupBasket>;

const basketName = BasketInput.shape.name.describe("A basket's name: one of this file, or one the engine has.");
/** The engine's Allocation, by name. */
export const SetupAllocation = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("basket"), basket: basketName }),
  z.strictObject({
    mode: z.literal("rotation"),
    period: z.enum(["day", "week", "month"]),
    baskets: z.array(basketName).min(2).max(12),
    anchor: z.string().describe("When the first basket's turn starts (ISO date)."),
  }),
]);
export type SetupAllocation = z.infer<typeof SetupAllocation>;

/** Not in the file: the wallet is the engine's choice, `rebalance` is the older form of catchUpBps, and the rest is written differently here. */
const OTHERWISE = ["name", "enabled", "walletId", "allocation", "percentBps", "rebalance", "triggerAssets"] as const;
type Settings = Omit<StrategyInput, (typeof OTHERWISE)[number]>;
/** Every other setting of a strategy, by itself: the engine's schema without its defaults, so that what is left out is left alone. */
const settings = Object.fromEntries(
  Object.entries(StrategyInput.shape)
    .filter(([key]) => !(OTHERWISE as readonly string[]).includes(key))
    .map(([key, field]) => {
      let inner = field as z.ZodType;
      while (inner instanceof z.ZodDefault || inner instanceof z.ZodOptional) inner = inner.unwrap() as z.ZodType;
      return [key, inner.optional()];
    }),
) as { [K in keyof Settings]-?: z.ZodOptional<z.ZodType<NonNullable<Settings[K]> | (null extends Settings[K] ? null : never)>> };

export const SetupStrategy = z.strictObject({
  name: StrategyInput.shape.name,
  enabled: z.boolean().optional().describe("Whether it should be on. A new strategy starts off; switching it on is a step of its own."),
  allocation: SetupAllocation,
  percentBps: StrategyInput.shape.percentBps,
  triggerAssets: z.array(SetupToken).min(1).optional(),
  ...settings,
});
export type SetupStrategy = z.infer<typeof SetupStrategy>;

export const SetupFile = z.strictObject({
  diversifySetup: z.literal(SETUP_VERSION).describe("The version of this format."),
  notes: z.array(z.string()).optional().describe("What the export could not put in the file, for the reader; ignored."),
  baskets: z.array(SetupBasket).max(500).default([]),
  strategies: z.array(SetupStrategy).max(500).default([]),
});
export type SetupFile = z.infer<typeof SetupFile>;

/** What the engine has. */
export interface SetupState {
  baskets: readonly Basket[];
  strategies: readonly Strategy[];
  /** The owner's choice for new strategies (Settings, Trading): shown in the plan of a new one that names none. */
  defaultPricingPolicy?: PricingPolicy | undefined;
}

export const SetupKind = z.enum(["basket", "strategy"]);
export type SetupKind = z.infer<typeof SetupKind>;
/** Something of the engine by its name, with the id that tells two of one name apart. */
export const SetupRef = z.object({ kind: SetupKind, name: z.string(), id: z.string() });
export type SetupRef = z.infer<typeof SetupRef>;

export const SetupChange = z.object({
  field: z.string(),
  from: z.unknown().describe("What the engine has; null for something new."),
  to: z.unknown().describe("What is sent, as the single command takes it; baskets by name."),
});
export type SetupChange = z.infer<typeof SetupChange>;

/** One request of applying a file. Switching a strategy is always one of its own. */
export const SetupStep = z.object({
  action: z.enum(["switch_off", "create", "update", "switch_on"]),
  kind: SetupKind,
  name: z.string(),
  id: z.string().nullable().describe("Null: it does not exist yet."),
  changes: z.array(SetupChange),
});
export type SetupStep = z.infer<typeof SetupStep>;

export interface SetupProblem {
  /** Where in the file, "strategies.0.allocation.basket"; empty: it is about the engine. */
  path: string;
  message: string;
}

export interface SetupPlan {
  /** In the order they are to be made. Empty: the engine is as the file says. */
  steps: SetupStep[];
  unchanged: SetupRef[];
  /** What the engine has and the file does not name: left alone, never deleted. */
  notInFile: SetupRef[];
  notes: string[];
  /** The file can't be applied; `steps` is empty then. */
  problems: SetupProblem[];
}

// ---------- comparing ----------

/** The same JSON whatever the order of the keys. */
export function canonical(value: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x !== undefined)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, x]) => [k, sorted(x)]),
          )
        : v;
  return JSON.stringify(sorted(value)) ?? "null";
}

/** A basket's tokens as the engine keeps them; their order on the screen is not a change, the order of an item's alternatives is. */
const itemsKey = (chain: ChainKey, items: readonly BasketItem[]): string =>
  canonical(
    items
      .map((i) => {
        const on = i.chain ?? chain;
        return [`${on}:${normalizeAsset(on, i.token)}`, i.weightBps, (i.alternatives ?? []).map((a) => normalizeAsset(on, a))] as const;
      })
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const assetsKey = (chain: ChainKey, assets: readonly string[]): string =>
  canonical([...new Set(assets.map((a) => (a === "*" ? a : normalizeAsset(chain, a))))].sort());

const destinationKey = (chain: ChainKey, d: Destination): string =>
  canonical(
    d.mode === "hold" ? d : { ...d, address: normalizeAsset(chain, d.address), family: { evm: d.family?.evm?.toLowerCase(), solana: d.family?.solana } },
  );

const allocationKey = (a: SetupAllocation): string =>
  canonical(a.mode === "basket" ? { ...a, basket: plainName(a.basket) } : { ...a, baskets: a.baskets.map(plainName) });

/** The names a strategy buys from, as the file writes them. */
export const basketsOf = (a: SetupAllocation): string[] => (a.mode === "basket" ? [a.basket] : a.baskets);
const basketIds = (a: Allocation): string[] => (a.mode === "basket" ? [a.basketId] : a.basketIds);

/** The engine's allocation by name; a basket that is gone keeps its id. */
function namedAllocation(a: Allocation, baskets: readonly Basket[]): SetupAllocation {
  const name = (id: string) => baskets.find((b) => b.id === id)?.name ?? id;
  return a.mode === "basket"
    ? { mode: "basket", basket: name(a.basketId) }
    : { mode: "rotation", period: a.period, baskets: a.basketIds.map(name), anchor: a.anchor };
}

/** In groups of two and more that share a key. */
function shared<T>(list: readonly T[], key: (x: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const x of list) groups.set(key(x), [...(groups.get(key(x)) ?? []), x]);
  return [...groups.values()].filter((g) => g.length > 1);
}

const isClosed = (s: Strategy): boolean => s.lifecycle === "closing" || s.lifecycle === "settlement_pending" || s.lifecycle === "archived";
/** What a file may speak of: a closed strategy is history, nothing changes it. */
export const openStrategies = (state: SetupState): Strategy[] => state.strategies.filter((s) => !isClosed(s));

const refOf = (kind: SetupKind, x: { name: string; id: string }): SetupRef => ({ kind, name: x.name, id: x.id });

/** One field: a change when the two are not the same thing, however they are written. */
function change(field: string, from: unknown, to: unknown, key: (v: never) => string = canonical): SetupChange[] {
  if (to === undefined || (from !== undefined && key(from as never) === key(to as never))) return [];
  return [{ field, from: from ?? null, to }];
}

function basketChanges(want: SetupBasket, has: Basket | null): SetupChange[] {
  const chain = has?.chain ?? want.chain;
  return [
    ...change("name", has?.name, want.name),
    ...change("chain", has?.chain, want.chain),
    ...change("description", has?.description, want.description),
    ...change("sector", has?.sector, want.sector),
    // On another chain the same addresses are other tokens.
    ...change("items", chain === want.chain ? has?.items : undefined, want.items.map(itemOf), (v) => itemsKey(want.chain, v)).map((c) => ({
      ...c,
      from: has?.items ?? null,
    })),
  ];
}

/** The price policy and its older two-field form are stored to agree: both are given, so that the change is shown whole. */
function agreedStockRules(want: SetupStrategy, has: Strategy | null, state: SetupState): Pick<SetupStrategy, "stockRules" | "pricingPolicy"> {
  const { stockRules: rules, pricingPolicy: policy } = want;
  if (!rules) return { pricingPolicy: policy ?? (has ? undefined : state.defaultPricingPolicy) };
  if (policy) {
    const agreed = stockRulesWithPolicy(rules, policy);
    return { stockRules: agreed.rules, pricingPolicy: agreed.policy };
  }
  const sameHours = has?.stockRules.tradingHours === rules.tradingHours && has.stockRules.closedMarket === rules.closedMarket;
  return sameHours ? { stockRules: rules } : { stockRules: rules, pricingPolicy: pricingPolicyOf(rules) };
}

function strategyChanges(want: SetupStrategy, has: Strategy | null, chain: ChainKey, state: SetupState): SetupChange[] {
  const { name, enabled: _enabled, allocation, percentBps, triggerAssets, destination, ...rest } = want;
  const plain = { ...rest, ...agreedStockRules(want, has, state) } as Record<string, unknown>;
  // One saved before the policy existed may hold the older fields as they were: the policy says what they mean.
  const now = (has ? { ...has, stockRules: stockRulesWithPolicy(has.stockRules, has.pricingPolicy).rules } : {}) as Record<string, unknown>;
  return [
    ...change("name", has?.name, name),
    ...change("allocation", has ? namedAllocation(has.allocation, state.baskets) : undefined, allocation, allocationKey),
    ...change("percentBps", has?.percentBps, percentBps),
    ...change(
      "triggerAssets",
      has?.triggerAssets,
      triggerAssets?.map((t) => t.token),
      (v) => assetsKey(chain, v),
    ),
    ...Object.keys(plain).flatMap((field) => change(field, now[field], plain[field])),
    ...change("destination", has?.destination, destination, (v) => destinationKey(chain, v)),
  ];
}

/** The things of one kind by name, and what makes a name useless: two of them, in the file or on the engine. */
function matchNames<W extends { name: string }, H extends { name: string; id: string }>(
  kind: SetupKind,
  list: string,
  wanted: readonly W[],
  there: readonly H[],
): { pairs: { want: W; has: H | null; path: string }[]; problems: SetupProblem[] } {
  const problems: SetupProblem[] = [];
  const pairs = wanted.map((want, i) => {
    const path = `${list}.${i}`;
    const first = wanted.findIndex((w) => plainName(w.name) === plainName(want.name));
    if (first < i) problems.push({ path: `${path}.name`, message: `the same name as ${list}.${first}` });
    const hits = there.filter((h) => plainName(h.name) === plainName(want.name));
    if (hits.length > 1) problems.push({ path: `${path}.name`, message: sharedName(kind, hits) });
    return { want, has: hits[0] ?? null, path };
  });
  return { pairs, problems };
}

const sharedName = (kind: SetupKind, hits: readonly { id: string }[]): string =>
  `the engine has ${hits.length} ${kind === "basket" ? "baskets" : "strategies"} of this name (${hits.map((h) => h.id).join(", ")}): rename all but one`;

/** The chain of every basket a strategy is to buy, or what is wrong with its name. */
function allocationProblems(want: SetupStrategy, has: Strategy | null, path: string, file: SetupFile, state: SetupState): SetupProblem[] {
  const at = (i: number) => `${path}.allocation.${want.allocation.mode === "basket" ? "basket" : `baskets.${i}`}`;
  const chains: (ChainKey | null)[] = [];
  const problems = basketsOf(want.allocation).flatMap((name, i): SetupProblem[] => {
    const here = file.baskets.find((b) => plainName(b.name) === plainName(name));
    const hits = state.baskets.filter((b) => plainName(b.name) === plainName(name));
    chains[i] = here?.chain ?? hits[0]?.chain ?? null;
    if (hits.length > 1) return [{ path: at(i), message: sharedName("basket", hits) }];
    return chains[i] ? [] : [{ path: at(i), message: "no basket of this name, neither in the file nor on the engine" }];
  });
  const home = has?.chain ?? chains[0];
  const strange = chains.findIndex((c) => c !== null && c !== home);
  if (problems.length === 0 && strange >= 0)
    problems.push({ path: at(strange), message: `the basket is on ${chains[strange]}, ${has ? "the strategy" : "the first one"} on ${home}` });
  return problems;
}

/** The engine refuses to move a basket to another chain while a strategy, closed ones too, buys it. */
function chainProblems(pairs: readonly { want: SetupBasket; has: Basket | null; path: string }[], state: SetupState): SetupProblem[] {
  return pairs.flatMap(({ want, has, path }) => {
    if (!has || has.chain === want.chain || !state.strategies.some((s) => basketIds(s.allocation).includes(has.id))) return [];
    return [{ path: `${path}.chain`, message: `strategies use this basket on ${has.chain}: its chain can't change` }];
  });
}

/** Lowering a share comes first: together two strategies of a wallet never take more than all of a deposit, also in between. */
const byShare = (a: SetupStep, b: SetupStep): number => {
  const grows = (s: SetupStep) => {
    const share = s.changes.find((c) => c.field === "percentBps");
    return share ? Math.sign(Number(share.to) - Number(share.from)) : 0;
  };
  return grows(a) - grows(b);
};

/**
 * What would make the engine as the file says, in the order it is to be done: strategies that go off, baskets, strategies, and last those
 * that go on. Nothing is deleted, and nothing here is guessed: a name that could mean two things is a problem, not a choice.
 */
export function planSetup(file: SetupFile, state: SetupState): SetupPlan {
  const open = openStrategies(state);
  const baskets = matchNames("basket", "baskets", file.baskets, state.baskets);
  const strategies = matchNames("strategy", "strategies", file.strategies, open);
  const problems = [
    ...baskets.problems,
    ...chainProblems(baskets.pairs, state),
    ...strategies.problems,
    ...strategies.pairs.flatMap(({ want, has, path }) => allocationProblems(want, has, path, file, state)),
  ];
  const named = <T extends { id: string }>(pairs: readonly { has: T | null }[]) => new Set(pairs.flatMap((p) => (p.has ? [p.has.id] : [])));
  const inFile = new Set([...named(baskets.pairs), ...named(strategies.pairs)]);
  const notInFile = [...state.baskets.map((b) => refOf("basket", b)), ...open.map((s) => refOf("strategy", s))].filter((r) => !inFile.has(r.id));
  if (problems.length > 0) return { steps: [], unchanged: [], notInFile, notes: [], problems };

  const chainOf = (want: SetupStrategy, has: Strategy | null): ChainKey => {
    const first = plainName(basketsOf(want.allocation)[0]!);
    return has?.chain ?? [...file.baskets, ...state.baskets].find((b) => plainName(b.name) === first)!.chain;
  };
  const step = (kind: SetupKind, want: { name: string }, has: { id: string } | null, changes: SetupChange[]): SetupStep[] =>
    changes.length === 0 ? [] : [{ action: has ? "update" : "create", kind, name: want.name, id: has?.id ?? null, changes }];
  const switches = (on: boolean): SetupStep[] =>
    strategies.pairs
      .filter(({ want, has }) => want.enabled === on && (has?.enabled ?? false) !== on)
      .map(({ want, has }) => ({
        action: on ? "switch_on" : "switch_off",
        kind: "strategy",
        name: want.name,
        id: has?.id ?? null,
        changes: [{ field: "enabled", from: has?.enabled ?? false, to: on }],
      }));
  const steps = [
    ...switches(false),
    ...baskets.pairs.flatMap(({ want, has }) => step("basket", want, has, basketChanges(want, has))),
    ...strategies.pairs.flatMap(({ want, has }) => step("strategy", want, has, strategyChanges(want, has, chainOf(want, has), state))).sort(byShare),
    ...switches(true),
  ];
  const touched = (kind: SetupKind, name: string) => steps.some((s) => s.kind === kind && s.name === name);
  const unchanged = [
    ...baskets.pairs.flatMap(({ has }) => (has ? [refOf("basket", has)] : [])),
    ...strategies.pairs.flatMap(({ has }) => (has ? [refOf("strategy", has)] : [])),
  ].filter((r) => !touched(r.kind, r.name));
  return { steps, unchanged, notInFile, notes: notesOf(steps, notInFile, state), problems };
}

/** What a reader of the plan could take for something else. */
function notesOf(steps: readonly SetupStep[], notInFile: readonly SetupRef[], state: SetupState): string[] {
  const made = steps.filter((s) => s.action === "create");
  const kinds = SetupKind.options.filter((k) => made.some((s) => s.kind === k) && notInFile.some((r) => r.kind === k));
  return [
    ...kinds.map((k) => `A name the engine does not know makes a new ${k}. To rename one, change its name on the engine and in the file.`),
    ...made
      .filter((s) => s.kind === "strategy" && state.strategies.some((x) => isClosed(x) && plainName(x.name) === plainName(s.name)))
      .map((s) => `A strategy named ${s.name} was closed: this makes a new one, with a wallet of its own.`),
  ];
}

/** Every token a file names, with the chain it is on there. */
export function setupTokens(file: SetupFile): (SetupToken & { chain: ChainKey; path: string })[] {
  return file.baskets.flatMap((b, n) =>
    b.items.flatMap((i, m) => {
      const chain = i.chain ?? b.chain;
      const at = `baskets.${n}.items.${m}`;
      return [
        { token: i.token, symbol: i.symbol, chain, path: at },
        ...(i.alternatives ?? []).map((a, k) => ({ ...a, chain, path: `${at}.alternatives.${k}` })),
      ];
    }),
  );
}

/** The address decides, so a symbol that says something else is worth a word: one of the two is a slip. */
export const symbolNotes = (file: SetupFile, symbolOf: (chain: ChainKey, token: string) => string | null): string[] =>
  setupTokens(file).flatMap(({ token, symbol: said, chain, path }) => {
    const known = said === undefined || token === "cash" ? null : symbolOf(chain, token);
    return known && known !== said ? [`${path}: ${token} on ${chain} is ${known}, not ${said}. The address decides.`] : [];
  });

// ---------- what two moments have in common ----------

/** What an edit replaces: compared before each write, so that nobody's change in between is lost. */
export function editableOf(kind: SetupKind, x: Basket | Strategy): Record<string, unknown> {
  const fields = Object.keys(kind === "basket" ? BasketInput.shape : StrategyInput.shape);
  return Object.fromEntries(fields.map((f) => [f, (x as Record<string, unknown>)[f]]));
}

/** The fields that are not what they were. */
export const movedFields = (was: Record<string, unknown>, is: Record<string, unknown>): string[] =>
  Object.keys({ ...was, ...is }).filter((f) => canonical(was[f]) !== canonical(is[f]));

// ---------- writing the file ----------

export interface SetupExport {
  file: SetupFile;
  problems: SetupProblem[];
}

/** The engine's baskets and open strategies as a file; `symbolOf` names a token for the reader, or answers null. */
export function setupOf(state: SetupState, symbolOf: (chain: ChainKey, token: string) => string | null): SetupExport {
  const open = openStrategies(state);
  const token = (chain: ChainKey, t: string): SetupToken => {
    const known = t === "*" || t === "cash" ? null : symbolOf(chain, t);
    return { token: t, ...(known && { symbol: known.slice(0, 100) }) };
  };
  const twice = <T extends { name: string; id: string }>(kind: SetupKind, list: readonly T[]): SetupProblem[] =>
    shared(list, (x) => plainName(x.name)).map((g) => ({ path: g[0]!.name, message: sharedName(kind, g) }));
  const notes = [
    ...shared(open, (s) => s.walletId).map(
      (g) => `${g.map((s) => s.name).join(", ")} share a wallet: made from this file on another engine, each gets one of its own.`,
    ),
    ...open.filter((s) => s.laneTransfers).map((s) => `${s.name} may move money between chains: that switch is the owner's, so it is not in the file.`),
  ];
  const file: SetupFile = {
    diversifySetup: SETUP_VERSION,
    ...(notes.length > 0 && { notes }),
    baskets: state.baskets.map((b) => ({
      name: b.name,
      chain: b.chain,
      description: b.description,
      sector: b.sector,
      items: b.items.map(({ token: t, weightBps, chain, alternatives }) => ({
        ...token(chain ?? b.chain, t),
        weightBps,
        ...(chain && { chain }),
        ...(alternatives?.length && { alternatives: alternatives.map((a) => token(chain ?? b.chain, a)) }),
      })),
    })) as SetupBasket[],
    strategies: open.map((s) => {
      const all = s as Record<string, unknown>;
      return {
        name: s.name,
        enabled: s.enabled,
        allocation: namedAllocation(s.allocation, state.baskets),
        percentBps: s.percentBps,
        triggerAssets: s.triggerAssets.map((t) => token(s.chain, t)),
        ...Object.fromEntries(Object.keys(settings).flatMap((k) => (all[k] === undefined ? [] : [[k, all[k]]]))),
      } as SetupStrategy;
    }),
  };
  return { file, problems: [...twice("basket", state.baskets), ...twice("strategy", open)] };
}
