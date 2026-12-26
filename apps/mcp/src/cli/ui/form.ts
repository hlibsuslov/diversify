import { type ChainKey, formatUnits, Wallet } from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../../client.ts";
import { safeText } from "../../format.ts";
import { createToolContext, toBaseUnits, ToolError } from "../../toolkit.ts";
import { fieldsOf, type Field } from "../args.ts";
import { phraseFor } from "../consent.ts";
import { isAutoConfirm, short } from "../help.ts";
import type { Command } from "../owner-commands.ts";
import { dial, equally, levels, weights, type Part } from "./dials.ts";
import { levelsOf, scaleOf } from "./scales.ts";
import { decimalsOf, findTokens, freeOf, isToken, ownNames, sameAddress, sourceOf, type Choice } from "./sources.ts";
import { choice, question, type Option, type Widget } from "./widgets.ts";
import type { Theme } from "./text.ts";

/** Thrown when the person goes back: nothing was done. */
export class GaveUp extends Error {}

export interface Asker {
  theme: Theme;
  api: DiversifyClient;
  show<T>(widget: Widget<T>): Promise<T>;
  /** Runs something slow behind a spinner. */
  busy<T>(what: string, work: Promise<T>): Promise<T>;
  readFile(path: string): string;
}

type Json = {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  anyOf?: Json[];
  oneOf?: Json[];
  items?: Json;
  properties?: Record<string, Json>;
  required?: string[];
  description?: string;
};

/** percentBps -> "percent": people are asked in percent and never see basis points. */
const isShare = (field: string): boolean => /(?:Bps|^bps)$/.test(field);
export const words = (field: string): string =>
  field
    .replace(/^bps$/, "share")
    .replace(/Bps$/, "")
    .replace(/_/g, " ")
    .replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const variantsOf = (s: Json): Json[] => s.oneOf ?? s.anyOf ?? [s];

/** The word that tells one variant of an object from another: {"mode":"basket", …}. */
const tagOf = (s: Json): string | null => {
  const tag = Object.values(s.properties ?? {}).find((p) => typeof p.const === "string");
  return tag ? words(String(tag.const)) : null;
};

export interface Completed {
  args: Record<string, unknown>;
  /** What was picked, by name: people do not know ids by heart. */
  names: Record<string, string>;
  /** The plan to be read before agreeing to it. */
  detail: string | null;
}

/** Not required by the schema, and still nothing to answer without it. */
const ASKED_TOO: Record<string, string> = { recommend_asset_placement: "query" };

/** What a change starts from: an object given in part would set the rest of it back to the defaults. */
async function currentOf(ui: Asker, command: Command, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const one = z.looseObject({});
  const among = async (path: string, id: unknown) => (await ui.busy("Reading", ui.api.get(path, z.array(one)))).find((x) => x.id === id) ?? null;
  if (command.name === "update_strategy") return among("/api/strategies", args.strategyId);
  if (command.name === "update_basket") return among("/api/baskets", args.basketId);
  if (command.name === "update_settings") return ui.busy("Reading", ui.api.get("/api/settings", one));
  return null;
}

/** A list of tokens with their weights: a basket. */
const hasWeights = (schema: Json): boolean => schema.type === "array" && !!schema.items?.properties?.token && !!schema.items.properties.weightBps;

const IDS = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
/** Puts names in the place of the ids of what is there now. */
async function namesIn(ui: Asker, current: unknown): Promise<(text: string) => string> {
  if (JSON.stringify(current).search(IDS) === -1) return (text) => text;
  const labels = new Map((await ui.busy("Reading", ownNames(ui.api))).map((c) => [String(c.value), c.label]));
  return (text) => text.replace(IDS, (id) => labels.get(id) ?? id);
}

/** Of a value the engine gave, what the schema takes back. */
function known(schema: Json, value: unknown): unknown {
  if (Array.isArray(value)) return schema.items ? value.map((v) => known(schema.items!, v)) : value;
  if (typeof value !== "object" || value === null || !schema.properties) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k, v]) => k in schema.properties! && v !== null && v !== undefined)
      .map(([k, v]) => [k, known(schema.properties![k]!, v)]),
  );
}

/** A check of one piece of a value, as its schema has it. */
function checkOf(schema: Json, share: boolean): (v: unknown) => string | null {
  const parsed = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
  return (value) => {
    const r = parsed.safeParse(value);
    return r.success ? null : issues(r.error, share);
  };
}
const issues = (error: z.ZodError, share: boolean): string => {
  const said = error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ");
  return share ? said.replace(/\d+/g, (n) => `${Number(n) / 100}%`) : said;
};

function take(args: Record<string, unknown>, f: Field, picked: Choice): void {
  args[f.name] = picked.value;
  // Worked out for the engine already: a unit typed before would have it converted a second time.
  if (picked.converted) delete args.unit;
}

/** Another wallet was chosen after the asset and the amount were: on another chain the same number is another sum, so both are asked again. */
async function askAgain(
  chosen: Field,
  fields: Field[],
  given: Record<string, unknown>,
  args: Record<string, unknown>,
  ask: (f: Field) => Promise<void>,
): Promise<void> {
  if (chosen.name !== "walletId" || args.walletId === undefined) return;
  const again = fields.filter((f) => f.required && ["asset", "amount"].includes(f.name) && given[f.name] === undefined);
  for (const f of again) delete args[f.name];
  for (const f of again) await ask(f);
}

/** The missing arguments of a command, asked for one by one. What was typed already is kept; secrets are asked for later, once agreed. */
export async function complete(ui: Asker, command: Command, given: Record<string, unknown>): Promise<Completed> {
  const args = { ...given };
  let detail: string | null = null;
  const names: Record<string, string> = {};
  const secrets = command.owner?.secrets ?? [];
  const json = z.toJSONSchema(z.object(command.inputSchema), { io: "input", unrepresentable: "any" }) as Json;
  const fields = fieldsOf(command.inputSchema).filter(
    (f) => !secrets.includes(f.name) && !isAutoConfirm(f) && phraseFor(command, { ...args, [f.name]: undefined })?.field !== f.name,
  );
  let current: Record<string, unknown> | null = null;
  const ask = async (f: Field) => {
    const chain = args.chain ?? current?.chain ?? (command.name === "create_bridge" ? await chainOf(ui, { walletId: args.destWalletId }) : undefined);
    const picked = await askField(ui, command, f, json.properties![f.name]!, { ...args, ...(chain !== undefined && { chain }) }, current?.[f.name]);
    // Nothing of it was chosen: it stays as it is.
    if (picked.value === undefined) return;
    take(args, f, picked);
    delete names[f.name];
    if (picked.label && picked.label !== picked.value) names[f.name] = [picked.label, picked.note].filter(Boolean).join(", ");
    for (const [name, value] of Object.entries(picked.also ?? {})) if (name in command.inputSchema && args[name] === undefined) args[name] = value;
    detail = picked.detail ?? detail;
  };
  // Amounts have two forms, so neither is required by the schema.
  const amount = "amountBaseUnits" in command.inputSchema ? fields.find((f) => f.name === "amount") : undefined;
  for (const f of fields) {
    if (args[f.name] !== undefined || (f === amount && args.amountBaseUnits !== undefined)) continue;
    if (f.required || f === amount || ASKED_TOO[command.name] === f.name) await ask(f);
  }

  // An address outside the book needs a name and the owner's password.
  if (command.name === "withdraw" && args.newAddress === undefined) {
    const known = await ui.busy("Reading the address book", sourceOf(command, "to")!(ui.api, args));
    if (!known.some((c) => sameAddress(String(c.value), String(args.to)))) args.newAddress = true;
  }
  if (command.name === "withdraw" && args.newAddress === true && args.saveAs === undefined) await ask(fields.find((f) => f.name === "saveAs")!);
  if (!command.annotations.readOnlyHint) {
    // transactionsChecked answers a refusal that listed them: offered before, it would be a word about nothing.
    const rest = () =>
      fields
        .filter(
          (f) =>
            !f.required &&
            args[f.name] === undefined &&
            !["amount", "amountBaseUnits", "unit", "idempotencyKey", "confirm", "newAddress", "saveAs", "transactionsChecked"].includes(f.name),
        )
        // What a basket is about comes before its description.
        .sort((a, b) => Number(hasWeights(json.properties![b.name]!)) - Number(hasWeights(json.properties![a.name]!)));
    // Only when nothing optional was typed: whoever typed options knows them.
    let more = rest().length > 0 && !fields.some((f) => !f.required && f !== amount && given[f.name] !== undefined);
    if (more) current = await currentOf(ui, command, args);
    const called = current ? await namesIn(ui, current) : (text: string) => text;
    const now = (f: Field) => {
      const value = current?.[f.name];
      if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) return "";
      return `now ${hasWeights(json.properties![f.name]!) ? `${(value as unknown[]).length} in it` : short(called(spoken(f.name, value)), 60)}. `;
    };
    const note = (f: Field) => (f.description === f.name ? "" : isShare(f.name) ? "In percent." : short(f.description, 120));
    while (more && rest().length > 0) {
      const next = await ui.show(
        choice<Field | "go">(ui.theme, {
          title: command.title,
          body: ["Anything else? These are optional."],
          filter: rest().length > 8,
          options: [
            { label: "Continue", value: "go" },
            ...rest().map((f) => ({ label: capital(words(f.name.replace(/[a-z]Id$/, (x) => x[0]!))), note: now(f) + note(f), value: f })),
          ],
        }),
      );
      if (next === null) throw new GaveUp();
      if (next === "go") more = false;
      else await ask(next).then(() => askAgain(next, fields, given, args, ask));
    }
  }
  return { args, names, detail };
}

async function askField(ui: Asker, command: Command, f: Field, schema: Json, args: Record<string, unknown>, now?: unknown): Promise<Choice> {
  const check = (value: unknown): string | null => {
    const parsed = command.inputSchema[f.name]!.safeParse(value);
    return parsed.success ? null : issues(parsed.error, isShare(f.name));
  };
  const source = sourceOf(command, f.name);
  // "Id as returned by the list tools" says nothing next to a list of names.
  const about: About = {
    name: f.name,
    share: isShare(f.name),
    title: `${command.title}: ${words(f.name.replace(/Id$/, ""))}`,
    body: isShare(f.name)
      ? [IN_PERCENT]
      : f.description === f.name || (source && /[iI]d$/.test(f.name))
        ? []
        : [f.name === "amount" && "amountBaseUnits" in command.inputSchema ? "In whole units, for example 0.25." : short(f.description, 200)],
  };
  if (source) {
    const found = (await ui.busy("Reading", source(ui.api, args))).filter((c) => check(c.value) === null);
    const open = !(f.words.length > 0 || /Id$|^id$/.test(f.name));
    if (found.length > 0 || !open) {
      const options: Option<Choice | "type">[] = found.map((c) => ({ label: c.label, note: c.note, value: c }));
      if (open || found.length === 0) options.push({ label: "Type it", note: found.length === 0 ? "the list is empty" : "something else", value: "type" });
      const picked = await ui.show(choice(ui.theme, { ...about, options, filter: options.length > 9 }));
      if (picked === null) throw new GaveUp();
      if (picked !== "type") return picked;
      if (!isToken(command, f.name)) return { value: await typed(ui, about, schema, check), label: "" };
    }
  }
  // A whole backup, not its parts.
  if (command.name === "restore_vault" && f.name === "backup") return { value: await askFile(ui, about.title, check), label: "" };
  if (f.name === "amount" && !("amountBaseUnits" in command.inputSchema) && typeof args.asset === "string") {
    const decimals = await ui.busy("Reading", decimalsOf(ui.api, args));
    if (decimals !== null) return askAmount(ui, about.title, decimals, check, await partsOf(ui, command, args, true));
  }
  if (f.name === "amount" && "amountBaseUnits" in command.inputSchema) {
    const { picks, said } = await partsOf(ui, command, args, false);
    if (said.length > 0) return { value: await typed(ui, { ...about, body: [...about.body, ...said] }, schema, check, picks), label: "" };
  }
  if (isToken(command, f.name)) return askToken(ui, about, typeof args.chain === "string" ? args.chain : await chainOf(ui, args), check);
  return { value: await askValue(ui, command, schema, about, check, args, now), label: "" };
}

type Offer = { label: string; text: string };
type Parts = { picks: Offer[]; said: string[] };
/** Parts of what is free on the wallet, worked out to the last digit: put on the line, where the sum is read before it is sent. */
async function partsOf(ui: Asker, command: Command, args: Record<string, unknown>, max: boolean): Promise<Parts> {
  const held = await ui.busy(
    "Reading",
    freeOf(ui.api, command, args).catch(() => null),
  );
  if (!held) return { picks: [], said: [] };
  const free = held.amount > 0n ? held.amount : 0n;
  const coin = [args.asset, args.assetIn].includes("native");
  const picks = [
    ...[25n, 50n, 75n].map((part) => ({ label: `${part}%`, text: formatUnits((free * part) / 100n, held.decimals) })),
    // "max" leaves the engine to keep what the network fee needs; without it all of the coin fees are paid in is not offered.
    ...(max ? [{ label: "max", text: "max" }] : coin ? [] : [{ label: "all", text: formatUnits(free, held.decimals) }]),
  ];
  return { picks: free > 0n ? picks.filter((p) => p.text !== "0") : [], said: [`Free on the wallet: ${formatUnits(free, held.decimals)} ${held.symbol}.`] };
}

/** An amount the engine takes in base units, typed in whole ones: 5 must not become 0.000005. */
async function askAmount(ui: Asker, title: string, decimals: number, check: (v: unknown) => string | null, { picks, said }: Parts): Promise<Choice> {
  const read = (text: string) =>
    text.trim() === "max" ? "max" : toBaseUnits({ amount: text.trim() }, { decimals } as Parameters<typeof toBaseUnits>[1], "it");
  const text = await ui.show(
    question(ui.theme, {
      title,
      body: ["In whole units, for example 0.25, or max for all there is.", ...said],
      picks: picks.filter((p) => p.text !== "max" || check("max") === null),
      check: (v) => {
        try {
          return check(read(v));
        } catch (error) {
          if (error instanceof ToolError) return error.message;
          throw error;
        }
      },
    }),
  );
  if (text === null) throw new GaveUp();
  const value = read(text);
  return { value, label: value === "max" ? "all there is" : formatUnits(BigInt(value), decimals), converted: true };
}

async function askFile(ui: Asker, title: string, check: (v: unknown) => string | null): Promise<unknown> {
  const read = (path: string): unknown => JSON.parse(ui.readFile(path.trim().replace(/^@/, "")));
  const path = await ui.show(
    question(ui.theme, {
      title,
      hint: "the path of the file",
      check: (v) => {
        try {
          return check(read(v)) === null ? null : "This is not such a file.";
        } catch {
          return "Can't read this file.";
        }
      },
    }),
  );
  if (path === null) throw new GaveUp();
  return read(path);
}

async function chainOf(ui: Asker, args: Record<string, unknown>): Promise<string | undefined> {
  if (typeof args.walletId !== "string") return undefined;
  const own = await ui.busy("Reading", ui.api.get("/api/wallets", z.array(Wallet)));
  return own.find((w) => w.id === args.walletId)?.chain;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A value in words: a share in percent, an object as its parts. */
export function spoken(field: string, value: unknown): string {
  if (typeof value === "number") return isShare(field) ? `${value / 100}%` : (/^weekdays?$/.test(field) && WEEKDAYS[value]) || String(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) return value.map((v) => spoken(field, v)).join("; ");
  if (typeof value === "object" && value !== null)
    return Object.entries(value)
      .map(([k, v]) => `${words(k)} ${spoken(k, v)}`)
      .join(", ");
  return safeText(String(value), 2_000);
}

/** The descriptions of these fields speak of basis points; 50 typed for 0.5% would be a hundred times too much. */
const IN_PERCENT = "In percent: 0.5 is half a percent.";

/** The variant a value is, by the same word. */
const tagIn = (schema: Json, value: unknown): string | null => {
  const [name] = Object.entries(schema.properties ?? {}).find(([, p]) => typeof p.const === "string") ?? [];
  const tag = name && typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
  return typeof tag === "string" ? words(tag) : null;
};

interface About {
  /** The field, where it is one: some are asked on a line of their own kind (scales.ts). */
  name?: string;
  title: string;
  body: string[];
  /** The value is a share, stored in hundredths of a percent. */
  share?: boolean;
  /** One of a list. */
  item?: boolean;
}

/** A token by its name: the address is picked from the catalog, not typed. */
async function askToken(ui: Asker, about: About, chain: string | undefined, check: (v: unknown) => string | null): Promise<Choice> {
  for (;;) {
    const text = await ui.show(
      question(ui.theme, { ...about, hint: "a name, a ticker or an address", check: (v) => (v.trim() ? null : "Type a name, a ticker or an address.") }),
    );
    if (text === null) throw new GaveUp();
    const query = text.trim();
    const exact = query === "native" || query === "cash" || query.length >= 32 || query.startsWith("0x");
    if (exact && check(query) === null) return { value: query, label: query };
    const found = (await ui.busy("Searching", findTokens(ui.api, query, chain))).filter((c) => check(c.value) === null);
    const picked = await ui.show(
      choice<Choice | "again">(ui.theme, {
        title: about.title,
        body: found.length > 0 ? ["A symbol proves nothing: check the address."] : [],
        options: [...found.map((c) => ({ label: c.label, note: c.note, value: c })), { label: "Search again", value: "again" as const }],
        filter: found.length > 8,
      }),
    );
    if (picked === null) throw new GaveUp();
    if (picked !== "again") return picked;
  }
}

/** Shares are stored in hundredths of a percent. */
const inSteps = (percent: number): boolean => Math.abs(percent * 100 - Math.round(percent * 100)) < 1e-6;

/** Any value a schema describes, piece by piece; what can't be asked in pieces is typed as JSON. */
async function askValue(
  ui: Asker,
  command: Command,
  schema: Json,
  about: About,
  check: (v: unknown) => string | null,
  args: Record<string, unknown>,
  now?: unknown,
): Promise<unknown> {
  const pick = async <T>(options: Option<T>[]): Promise<T> => {
    const picked = await ui.show(
      choice<{ v: T }>(ui.theme, { ...about, options: options.map((o) => ({ ...o, value: { v: o.value } })), filter: options.length > 9 }),
    );
    if (picked === null) throw new GaveUp();
    return picked.v;
  };
  const variants = variantsOf(schema);
  if (schema.enum) {
    const known = levelsOf(about.name, schema.enum);
    if (known) {
      const at = known.order.indexOf(String(now ?? schema.default ?? ""));
      const taken = await ui.show(
        levels(ui.theme, { ...about, stops: known.order.map((v) => ({ label: v, value: v })), at: at === -1 ? 0 : at, ends: known.ends }),
      );
      if (taken === null) throw new GaveUp();
      return taken.v;
    }
  }
  const scale = schema.type === "number" || schema.type === "integer" ? scaleOf(about.name) : null;
  if (scale) {
    const times = about.share ? 100 : 1;
    const stored = (n: number) => (times === 1 ? n : Math.round(n * times));
    const n = await ui.show(
      dial(ui.theme, {
        ...about,
        scale,
        now: typeof now === "number" ? now / times : undefined,
        check: (x) => (about.share && !inSteps(x) ? "In steps of 0.01%." : check(stored(x))),
      }),
    );
    if (n === null) throw new GaveUp();
    return stored(n);
  }
  if (schema.enum) return pick(schema.enum.map((v) => ({ label: words(String(v)), value: v })));
  if (schema.const !== undefined) return schema.const;
  if (schema.type === "boolean") {
    return pick([
      { label: "Yes", value: true },
      { label: "No", value: false },
    ]);
  }
  if (variants.length > 1) {
    const listed = variants.flatMap((v) => v.enum ?? (v.const !== undefined ? [v.const] : v.type === "null" ? [null] : []));
    if (variants.every((v) => v.enum || v.const !== undefined || v.type === "null"))
      return pick(listed.map((v) => ({ label: v === null ? "None" : words(String(v)), value: v })));
    if (variants.every((v) => v.type === "object" && tagOf(v))) {
      const variant = await pick(variants.map((v) => ({ label: capital(tagOf(v)!), value: v })));
      // The variant's own shape first, for what is missing; then the rules between its parts, which only the command's schema has.
      const shape = checkOf(variant, false);
      return askValue(ui, command, variant, about, (v) => shape(v) ?? check(v), args, tagOf(variant) === tagIn(variant, now) ? now : undefined);
    }
    const plain = variants.filter((v) => v.type !== "null");
    if (plain.length === 1) {
      const none =
        variants.length > plain.length &&
        (await pick([
          { label: "Set it", value: false },
          { label: "None", value: true },
        ]));
      return none ? null : askValue(ui, command, plain[0]!, about, check, args, now);
    }
    return typed(ui, about, schema, check);
  }
  if (schema.type === "object" && schema.properties) {
    const parts = schema.properties;
    const out = (typeof now === "object" && now !== null && !Array.isArray(now) ? known(schema, now) : {}) as Record<string, unknown>;
    const piece = async (name: string, part: Json) => {
      if (name === "token") {
        const token = await askToken(ui, partOf(about, name, part), typeof args.chain === "string" ? args.chain : undefined, () => null);
        out.token = token.value;
        // Found on another chain than the rest: said, or the engine would look for this address on the wrong one.
        const chain = token.also?.chain;
        if ("chain" in parts && typeof chain === "string" && chain !== args.chain) out.chain = chain;
        return;
      }
      const value = await askPart(ui, command, name, part, about, { ...args, ...out }, out[name]);
      if (value !== undefined) out[name] = value;
    };
    for (const [name, part] of Object.entries(parts)) {
      if (!schema.required?.includes(name) || out[name] !== undefined) continue;
      await piece(name, part);
    }
    // The parts that may be left out. Those of a list's items are for --args: a menu after every token would be too much.
    const problem = () => (Object.keys(out).length > 0 ? check(out) : null);
    const optional = () =>
      Object.keys(parts).filter((n) => parts[n]!.const === undefined && (now !== undefined || problem() !== null || !schema.required?.includes(n)));
    while (!about.item && optional().length > 0) {
      const wrong = problem();
      const next = await ui.show(
        choice<string>(ui.theme, {
          title: about.title,
          body: wrong ? [`Not complete yet: ${wrong}`] : [],
          filter: optional().length > 8,
          options: [
            { label: "Continue", value: "" },
            ...optional().map((n) => ({
              label: capital(words(n)),
              note: out[n] === undefined ? short(parts[n]!.description ?? "", 120) : `now ${short(spoken(n, out[n]), 80)}`,
              value: n,
            })),
          ],
        }),
      );
      if (next === null) throw new GaveUp();
      if (next !== "") await piece(next, parts[next]!);
      else if (!wrong) break;
    }
    // Nothing chosen: not an empty object, which would mean "all of it back to the defaults".
    if (Object.keys(out).length === 0) return undefined;
    return out;
  }
  if (hasWeights(schema)) {
    return askWeights(ui, schema, about, check, args, now);
  }
  if (schema.type === "array" && schema.items) {
    const out: unknown[] = Array.isArray(now) ? (known(schema, now) as unknown[]) : [];
    for (;;) {
      const said = out.map((v, i) => `${i + 1}. ${spoken("", v)}`);
      const wrong = out.length > 0 ? check(out) : null;
      if (out.length > 0) {
        const next = await ui.show(
          choice<"add" | "done" | "undo">(ui.theme, {
            title: about.title,
            body: [...said, ...(wrong ? ["", `Not complete yet: ${wrong}`] : [])],
            at: wrong ? 0 : 1,
            options: [
              { label: "Add another", value: "add" },
              { label: "Done", value: "done", note: wrong ? "not yet" : "" },
              { label: "Remove the last", value: "undo" },
            ],
          }),
        );
        if (next === null) throw new GaveUp();
        if (next === "undo") {
          out.pop();
          continue;
        }
        if (next === "done") {
          if (!wrong) return out;
          continue;
        }
      }
      out.push(await askPart(ui, command, "", schema.items, { title: `${about.title} ${out.length + 1}`, body: about.body, item: true }, args));
    }
  }
  return typed(ui, about, schema, check);
}

type Item = { token: string; weightBps: number; chain?: string } & Record<string, unknown>;
/** Tokens and their weights on one screen: what each has, and that they make a hundred. */
async function askWeights(
  ui: Asker,
  schema: Json,
  about: About,
  check: (v: unknown) => string | null,
  args: Record<string, unknown>,
  now: unknown,
): Promise<unknown> {
  const chain = typeof args.chain === "string" ? args.chain : undefined;
  const items = (Array.isArray(now) ? (known(schema, now) as Item[]) : []).map((item) => ({ ...item }));
  const names = new Map<string, Pick<Part, "label" | "note">>();
  const key = (i: Pick<Item, "token" | "chain">) => `${i.chain ?? ""}:${i.token}`;
  const named = await ui.busy(
    "Reading",
    createToolContext(ui.api)
      .resolveAssets(items.flatMap((i) => (i.token === "cash" || !(i.chain ?? chain) ? [] : [{ chain: (i.chain ?? chain) as ChainKey, asset: i.token }])))
      .catch(() => null),
  );
  for (const i of items) {
    const symbol = i.token === "cash" ? "cash" : named?.((i.chain ?? chain) as ChainKey, i.token)?.symbol;
    names.set(key(i), {
      label: symbol ? safeText(symbol, 24).replace(/^«|»$/g, "") : i.token,
      note: symbol && i.token !== "cash" ? `${i.chain ? `${i.chain} ` : ""}${i.token}` : "",
    });
  }
  const top = about.title.replace(/: items$/, "");
  const most = 20;
  // Until a weight was set by hand a new token shares evenly; after that it takes what is left.
  let even = items.length === 0;
  let at = 0;
  for (;;) {
    if (items.length === 0 || at === items.length) {
      const token = await askToken(ui, { ...about, title: `${top}: token ${items.length + 1}` }, chain, () => null).catch((error: unknown) => {
        // Back to the weights, not out of the basket: what was set so far stays.
        if (error instanceof GaveUp && items.length > 0) return null;
        throw error;
      });
      if (token) {
        const other = typeof token.also?.chain === "string" && token.also.chain !== chain ? { chain: token.also.chain } : {};
        const item = { token: String(token.value), weightBps: 0, ...other } as Item;
        const there = items.findIndex((i) => sameAddress(i.token, item.token) && i.chain === item.chain);
        if (there !== -1) at = there;
        else {
          items.push(item);
          names.set(key(item), { label: token.label, note: token.note ?? "" });
          if (even) for (const [i, bps] of equally(items.length).entries()) items[i]!.weightBps = bps;
          else item.weightBps = Math.max(0, 10_000 - items.reduce((n, i) => n + i.weightBps, 0));
          at = items.length - 1;
        }
      } else at = 0;
    }
    const before = items.map((i) => i.weightBps);
    const said = await ui.show(
      weights(ui.theme, { title: `${top}: weights`, parts: items.map((i) => ({ ...names.get(key(i))!, bps: i.weightBps })), most, at }),
    );
    if (said === null) throw new GaveUp();
    for (const i of [...said.gone].sort((a, b) => b - a)) items.splice(i, 1);
    if (said.gone.length > 0 || said.bps.some((bps, i) => bps !== before[i])) even = false;
    for (const [i, bps] of said.bps.entries()) items[i]!.weightBps = bps;
    if (said.next === "add") {
      at = items.length;
      continue;
    }
    const wrong = check(items);
    if (wrong === null) return items;
    await ui.show(
      choice<true>(ui.theme, {
        title: about.title,
        body: [`Not complete yet: ${wrong}`],
        tone: "warn",
        options: [{ label: "Back to the weights", value: true }],
      }),
    );
    at = 0;
  }
}

const partOf = (about: About, name: string, part: Json): About => ({
  name,
  share: isShare(name),
  title: name ? `${about.title}: ${words(name)}` : about.title,
  body: isShare(name) ? [IN_PERCENT] : part.description ? [short(part.description, 200)] : about.body,
});

async function askPart(ui: Asker, command: Command, name: string, part: Json, about: About, args: Record<string, unknown>, now?: unknown): Promise<unknown> {
  if (part.const !== undefined) return part.const;
  const inner = partOf(about, name, part);
  if (name === "weekday" || name === "weekdays") return askDays(ui, inner, name === "weekdays", now);
  const source = /^basketId$|^walletId$|^strategyId$/.test(name) ? sourceOf(command, name) : null;
  if (source) {
    const found = await ui.busy("Reading", source(ui.api, args));
    if (found.length > 0) {
      const picked = await ui.show(
        choice<Choice>(ui.theme, { ...inner, options: found.map((c) => ({ label: c.label, note: c.note, value: c })), filter: found.length > 9 }),
      );
      if (picked === null) throw new GaveUp();
      return picked.value;
    }
  }
  return askValue(ui, command, part, inner, checkOf(part, inner.share ?? false), args, now);
}

/** A day of the week by its name, or several: each pick puts one in or takes it out. */
async function askDays(ui: Asker, about: About, several: boolean, now: unknown): Promise<unknown> {
  const days = new Set(Array.isArray(now) ? now.map(Number) : []);
  const week = [1, 2, 3, 4, 5, 6, 0];
  let at = 0;
  for (;;) {
    const options: Option<number>[] = week.map((d) => ({ label: WEEKDAYS[d]!, value: d, note: days.has(d) || d === now ? "chosen" : "" }));
    if (days.size > 0) options.push({ label: "Done", value: -1 });
    const picked = await ui.show(choice(ui.theme, { ...about, options, at }));
    if (picked === null) throw new GaveUp();
    if (!several) return picked;
    if (picked === -1) return week.filter((d) => days.has(d));
    if (!days.delete(picked)) days.add(picked);
    at = week.indexOf(picked);
  }
}

/** One line of text, read as what the schema takes. */
async function typed(ui: Asker, about: About, schema: Json, check: (v: unknown) => string | null, picks: Offer[] = []): Promise<unknown> {
  const variants = variantsOf(schema);
  const takes = new Set(variants.map((v) => v.type));
  const read = (text: string): unknown => {
    const value = text.trim();
    if (value === "null" && takes.has("null")) return null;
    if ((takes.has("number") || takes.has("integer")) && value !== "" && Number.isFinite(Number(value.replace(/%$/, "")))) {
      const n = Number(value.replace(/%$/, ""));
      // What is too fine to be stored stays as typed, for the schema to refuse: rounded, 0.001% would be nothing.
      return !about.share ? Number(value) : inSteps(n) ? Math.round(n * 100) : value;
    }
    if (takes.has("string")) return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  };
  const isJson = takes.has("object") || takes.has("array") || takes.has(undefined);
  const text = await ui.show(
    question(ui.theme, {
      ...about,
      picks,
      hint: isJson ? "JSON" : about.share ? "percent" : takes.has("number") || takes.has("integer") ? "a number" : undefined,
      check: (v) => (v.trim() === "" ? "Type a value, or Esc to go back." : check(read(v))),
    }),
  );
  if (text === null) throw new GaveUp();
  return read(text);
}
