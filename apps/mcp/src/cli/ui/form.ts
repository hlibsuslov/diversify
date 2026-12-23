import { Wallet } from "@diversify/shared";
import { z } from "zod";
import type { DiversifyClient } from "../../client.ts";
import { safeText } from "../../format.ts";
import { fieldsOf, type Field } from "../args.ts";
import { phraseFor } from "../consent.ts";
import { isAutoConfirm, short } from "../help.ts";
import type { Command } from "../owner-commands.ts";
import { findTokens, isToken, sourceOf, type Choice } from "./sources.ts";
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
}

type Json = {
  type?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Json[];
  oneOf?: Json[];
  items?: Json;
  properties?: Record<string, Json>;
  required?: string[];
  description?: string;
};

/** percentBps -> "percent": people are asked in percent and never see basis points. */
export const words = (field: string): string =>
  field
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
  const ask = async (f: Field) => {
    const picked = await askField(ui, command, f, json.properties![f.name]!, args);
    args[f.name] = picked.value;
    if (picked.label && picked.label !== picked.value) names[f.name] = [picked.label, picked.note].filter(Boolean).join(", ");
    for (const [name, value] of Object.entries(picked.also ?? {})) if (name in command.inputSchema && args[name] === undefined) args[name] = value;
    detail = picked.detail ?? detail;
  };
  // Amounts have two forms, so neither is required by the schema.
  const amount = "amountBaseUnits" in command.inputSchema ? fields.find((f) => f.name === "amount") : undefined;
  for (const f of fields) {
    if (args[f.name] !== undefined || (f === amount && args.amountBaseUnits !== undefined)) continue;
    if (f.required || f === amount) await ask(f);
  }

  // An address outside the book needs a name and the owner's password.
  if (command.name === "withdraw" && args.newAddress === undefined) {
    const known = await ui.busy("Reading the address book", sourceOf(command, "to")!(ui.api, args));
    if (!known.some((c) => String(c.value).toLowerCase() === String(args.to).toLowerCase())) args.newAddress = true;
  }
  if (command.name === "withdraw" && args.newAddress === true && args.saveAs === undefined) await ask(fields.find((f) => f.name === "saveAs")!);
  if (!command.annotations.readOnlyHint) {
    const rest = () =>
      fields.filter((f) => !f.required && args[f.name] === undefined && !["amount", "amountBaseUnits", "idempotencyKey", "confirm"].includes(f.name));
    // Only when nothing optional was typed: whoever typed options knows them.
    let more = rest().length > 0 && !fields.some((f) => !f.required && f !== amount && given[f.name] !== undefined);
    while (more && rest().length > 0) {
      const next = await ui.show(
        choice<Field | "go">(ui.theme, {
          title: command.title,
          body: ["Anything else? These are optional."],
          filter: rest().length > 8,
          options: [
            { label: "Continue", value: "go" },
            ...rest().map((f) => ({ label: capital(words(f.name)), note: f.description === f.name ? "" : short(f.description, 120), value: f })),
          ],
        }),
      );
      if (next === null) throw new GaveUp();
      if (next === "go") more = false;
      else await ask(next);
    }
  }
  return { args, names, detail };
}

async function askField(ui: Asker, command: Command, f: Field, schema: Json, args: Record<string, unknown>): Promise<Choice> {
  const check = (value: unknown): string | null => {
    const parsed = command.inputSchema[f.name]!.safeParse(value);
    if (parsed.success) return null;
    const said = parsed.error.issues.map((i) => [i.path.join("."), i.message].filter(Boolean).join(": ")).join("; ");
    return about.share ? said.replace(/\d+/g, (n) => `${Number(n) / 100}%`) : said;
  };
  const source = sourceOf(command, f.name);
  // "Id as returned by the list tools" says nothing next to a list of names.
  const about = {
    share: /Bps$/.test(f.name),
    title: `${command.title}: ${words(f.name.replace(/Id$/, ""))}`,
    body: /Bps$/.test(f.name)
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
  if (isToken(command, f.name)) return askToken(ui, about, typeof args.chain === "string" ? args.chain : await chainOf(ui, args), check);
  return { value: await askValue(ui, command, schema, about, check, args), label: "" };
}

async function chainOf(ui: Asker, args: Record<string, unknown>): Promise<string | undefined> {
  if (typeof args.walletId !== "string") return undefined;
  const own = await ui.busy("Reading", ui.api.get("/api/wallets", z.array(Wallet)));
  return own.find((w) => w.id === args.walletId)?.chain;
}

/** A value in words: a share in percent, an object as its parts. */
export function spoken(field: string, value: unknown): string {
  if (typeof value === "number" && /Bps$/.test(field)) return `${value / 100}%`;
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

interface About {
  title: string;
  body: string[];
  /** The value is a share, stored in hundredths of a percent. */
  share?: boolean;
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

/** Any value a schema describes, piece by piece; what can't be asked in pieces is typed as JSON. */
async function askValue(
  ui: Asker,
  command: Command,
  schema: Json,
  about: About,
  check: (v: unknown) => string | null,
  args: Record<string, unknown>,
): Promise<unknown> {
  const pick = async <T>(options: Option<T>[]): Promise<T> => {
    const picked = await ui.show(
      choice<{ v: T }>(ui.theme, { ...about, options: options.map((o) => ({ ...o, value: { v: o.value } })), filter: options.length > 9 }),
    );
    if (picked === null) throw new GaveUp();
    return picked.v;
  };
  const variants = variantsOf(schema);
  if (schema.enum) return pick(schema.enum.map((v) => ({ label: words(String(v)), value: v })));
  if (schema.const !== undefined) return schema.const;
  if (schema.type === "boolean") {
    return pick([
      { label: "Yes", value: true },
      { label: "No", value: false },
    ]);
  }
  if (variants.length > 1) {
    if (variants.every((v) => v.type === "object" && tagOf(v))) {
      const variant = await pick(variants.map((v) => ({ label: capital(tagOf(v)!), value: v })));
      return askValue(ui, command, variant, about, () => null, args);
    }
    const plain = variants.filter((v) => v.type !== "null");
    if (plain.length === 1) {
      const none =
        variants.length > plain.length &&
        (await pick([
          { label: "Set it", value: false },
          { label: "None", value: true },
        ]));
      return none ? null : askValue(ui, command, plain[0]!, about, check, args);
    }
    return typed(ui, about, schema, check);
  }
  if (schema.type === "object" && schema.properties) {
    const out: Record<string, unknown> = {};
    for (const [name, part] of Object.entries(schema.properties)) {
      if (!schema.required?.includes(name)) continue;
      if (name === "token") {
        const token = await askToken(ui, partOf(about, name, part), typeof args.chain === "string" ? args.chain : undefined, () => null);
        out.token = token.value;
        // Found on another chain than the rest: said, or the engine would look for this address on the wrong one.
        const chain = token.also?.chain;
        if ("chain" in schema.properties && typeof chain === "string" && chain !== args.chain) out.chain = chain;
      } else out[name] = await askPart(ui, command, name, part, about, { ...args, ...out });
    }
    return out;
  }
  if (schema.type === "array" && schema.items) {
    const out: unknown[] = [];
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
      out.push(await askPart(ui, command, "", schema.items, { title: `${about.title} ${out.length + 1}`, body: about.body }, args));
    }
  }
  return typed(ui, about, schema, check);
}

const partOf = (about: About, name: string, part: Json): About => ({
  share: /Bps$/.test(name),
  title: name ? `${about.title}: ${words(name)}` : about.title,
  body: /Bps$/.test(name) ? [IN_PERCENT] : part.description ? [short(part.description, 200)] : about.body,
});

async function askPart(ui: Asker, command: Command, name: string, part: Json, about: About, args: Record<string, unknown>): Promise<unknown> {
  if (part.const !== undefined) return part.const;
  const inner = partOf(about, name, part);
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
  return askValue(ui, command, part, inner, () => null, args);
}

/** One line of text, read as what the schema takes. */
async function typed(ui: Asker, about: About, schema: Json, check: (v: unknown) => string | null): Promise<unknown> {
  const variants = variantsOf(schema);
  const takes = new Set(variants.map((v) => v.type));
  const read = (text: string): unknown => {
    const value = text.trim();
    if (value === "null" && takes.has("null")) return null;
    if ((takes.has("number") || takes.has("integer")) && value !== "" && Number.isFinite(Number(value.replace(/%$/, ""))))
      return about.share ? Math.round(Number(value.replace(/%$/, "")) * 100) : Number(value);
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
      hint: isJson ? "JSON" : about.share ? "percent" : takes.has("number") || takes.has("integer") ? "a number" : undefined,
      check: (v) => (v.trim() === "" ? "Type a value, or Esc to go back." : check(read(v))),
    }),
  );
  if (text === null) throw new GaveUp();
  return read(text);
}
