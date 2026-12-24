import { BasketInput, StrategyInput } from "@diversify/shared";
import type { z } from "zod";
import type { DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";

/** The write a command would send, caught before it left. */
export interface CaughtWrite {
  method: string;
  path: string;
  body: unknown;
  /** Fields of the target that would change; null when the write is not an edit of something read before. */
  changes: { field: string; from: unknown; to: unknown; reset?: boolean }[] | null;
}

class Caught extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  return isRecord(v)
    ? Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sorted(v[k])]),
      )
    : v;
}

/** A PUT replaces the whole object: an editable field it leaves out goes back to the engine's default, which is a change too. */
function resetFields(path: string, before: Record<string, unknown>, body: Record<string, unknown>): string[] {
  const editable = path.startsWith("/api/strategies/") ? StrategyInput.shape : path.startsWith("/api/baskets/") ? BasketInput.shape : {};
  return Object.keys(editable).filter((field) => before[field] !== undefined && body[field] === undefined);
}

/**
 * A client that reads and never writes: the first request that is not a GET is kept instead of sent. The tool builds its request
 * exactly as it would for real (it reads, merges and validates), so what is shown is what would go out.
 */
export function previewClient(real: DiversifyClient): { api: DiversifyClient; caught: () => CaughtWrite | null } {
  let write: CaughtWrite | null = null;
  const seen: { path: string; value: unknown }[] = [];

  /** What an edit replaces, among what the tool has just read: the object with the id in the path, or the same address read. */
  const target = (path: string): Record<string, unknown> | null => {
    const id = decodeURIComponent(path.split("/").at(-1) ?? "");
    for (const { path: from, value } of [...seen].reverse()) {
      const hit = [value].flat().find((v) => isRecord(v) && v.id === id);
      if (isRecord(hit)) return hit;
      if (from === path && isRecord(value)) return value;
    }
    return null;
  };
  const stop = (method: string, path: string, body: unknown): never => {
    const before = method === "PUT" || method === "PATCH" ? target(path) : null;
    write = {
      method,
      path,
      body,
      changes:
        before && isRecord(body)
          ? [
              ...Object.entries(body)
                .filter(([field, to]) => to !== undefined && !same(before[field], to))
                .map(([field, to]) => ({ field, from: before[field], to })),
              ...(method === "PUT" ? resetFields(path, before, body) : []).map((field) => ({ field, from: before[field], to: null, reset: true })),
            ]
          : null,
    };
    throw new Caught("not sent");
  };
  const get = async <S extends z.ZodType>(path: string, schema: S, opts?: Parameters<DiversifyClient["get"]>[2]): Promise<z.output<S>> => {
    const value = await real.get(path, schema, opts);
    seen.push({ path, value });
    return value;
  };
  return {
    api: {
      get,
      post: async (path, body) => stop("POST", path, body),
      patch: async (path, body) => stop("PATCH", path, body),
      put: async (path, body) => stop("PUT", path, body),
      delete: async (path) => stop("DELETE", path, undefined),
    },
    caught: () => write,
  };
}

export const shown = (v: unknown): string => (v === undefined ? "not set" : safeText(JSON.stringify(v), 100_000));

/** Weights of a basket, token by token: two JSON lists side by side tell nobody what changes. Null: it is not such a list. */
export function weightLines(from: unknown, to: unknown): string[] | null {
  const read = (v: unknown) =>
    Array.isArray(v) && v.length > 0 && v.every((i) => isRecord(i) && typeof i.token === "string" && typeof i.weightBps === "number")
      ? (v as { token: string; weightBps: number; chain?: string }[])
      : null;
  const [was, will] = [read(from), read(to)];
  if (!was || !will) return null;
  const key = (i: { token: string; chain?: string }) => `${i.token}${i.chain ? ` on ${i.chain}` : ""}`;
  const pct = (list: typeof was, k: string) => {
    const found = list.find((i) => key(i) === k);
    return found ? `${found.weightBps / 100}%` : "not in it";
  };
  // Anything else that differs in an item is not to be missed.
  const rest = (list: typeof was) => list.map((i) => ({ ...i, weightBps: 0 }));
  const more = same(rest(was).sort(byToken), rest(will).sort(byToken))
    ? []
    : will.map((i) => ({ i, old: was.find((x) => key(x) === key(i)) })).filter(({ i, old }) => old && !same({ ...i, weightBps: 0 }, { ...old, weightBps: 0 }));
  return [
    ...[...new Set([...was, ...will].map(key))]
      .filter((k) => pct(was, k) !== pct(will, k))
      .map((k) => `${safeText(k, 120)}: ${pct(was, k)} -> ${pct(will, k)}`),
    ...more.map(({ i, old }) => `${safeText(key(i), 120)}: ${shown(old)} -> ${shown(i)}`),
  ];
}
const byToken = (a: { token: string }, b: { token: string }): number => a.token.localeCompare(b.token);

/** The write for a person: what changes, was -> will be, or the request itself. */
export function writeText(w: CaughtWrite): string {
  const head = `${w.method} ${safeText(w.path, 300)}`;
  if (w.changes === null) return w.body === undefined ? head : `${head}\n  ${shown(w.body)}`;
  if (w.changes.length === 0) return `${head}\n  nothing would change`;
  return [head, ...w.changes.flatMap((c) => changeLines(c).map((l) => `  ${l}`))].join("\n");
}
type Change = NonNullable<CaughtWrite["changes"]>[number];
/** One field, was -> will be; a basket's weights token by token. */
export function changeLines(c: Change): string[] {
  const weights = c.reset ? null : weightLines(c.from, c.to);
  if (weights && weights.length > 0) return [`${c.field}:`, ...weights.map((l) => `  ${l}`)];
  return [`${c.field}: ${shown(c.from)} -> ${c.reset ? "the engine's default" : shown(c.to)}`];
}
