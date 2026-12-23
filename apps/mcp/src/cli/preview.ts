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

const shown = (v: unknown): string => (v === undefined ? "not set" : safeText(JSON.stringify(v), 100_000));

/** The write for a person: what changes, was -> will be, or the request itself. */
export function writeText(w: CaughtWrite): string {
  const head = `${w.method} ${safeText(w.path, 300)}`;
  if (w.changes === null) return w.body === undefined ? head : `${head}\n  ${shown(w.body)}`;
  if (w.changes.length === 0) return `${head}\n  nothing would change`;
  return [head, ...w.changes.map((c) => `  ${c.field}: ${shown(c.from)} -> ${c.reset ? "the engine's default" : shown(c.to)}`)].join("\n");
}
