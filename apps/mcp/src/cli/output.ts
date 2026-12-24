import { usageError } from "./exit.ts";

const keysOf = (v: unknown): string[] => {
  const one = Array.isArray(v) ? v.find((x) => typeof x === "object" && x !== null) : v;
  return typeof one === "object" && one !== null ? Object.keys(one) : [];
};

/** The value at `a.b`; a list on the way gives a list. Undefined: no such field anywhere. */
function at(value: unknown, path: readonly string[]): unknown {
  if (path.length === 0) return value;
  if (Array.isArray(value)) {
    const found = value.map((v) => at(v, path));
    return value.length > 0 && found.every((v) => v === undefined) ? undefined : found.map((v) => v ?? null);
  }
  if (typeof value !== "object" || value === null || !Object.hasOwn(value, path[0]!)) return undefined;
  return at((value as Record<string, unknown>)[path[0]!], path.slice(1));
}

/**
 * `--pick strategies.id,strategies.name`: only these fields, so an agent does not read thousands of characters for two values. Fields of
 * the same list stay together, a row each: {"strategies":[{"id":…,"name":…}]}. A field that is not there is an error that names those that are.
 */
export function pick(value: unknown, wanted: string): Record<string, unknown> {
  const paths = pickPaths(wanted);
  for (const p of paths) {
    const parts = p.split(".");
    if (at(value, parts) !== undefined) continue;
    const good = parts.findIndex((_, i) => at(value, parts.slice(0, i + 1)) === undefined);
    const above = parts.slice(0, good);
    const there = keysOf(above.reduce<unknown>((v, k) => (Array.isArray(v) ? v.flatMap((x) => at(x, [k])) : at(v, [k])), value));
    throw usageError(
      `--pick: there is no ${parts.slice(0, good + 1).join(".")}.`,
      there.length > 0 ? `There is: ${there.map((k) => [...above, k].join(".")).join(", ")}` : null,
    );
  }
  return build(
    value,
    paths.map((p) => p.split(".")),
  ) as Record<string, unknown>;
}

/** The fields asked for. Checked by itself before a call: whether they are there is known only from its answer. */
export function pickPaths(wanted: string): string[] {
  const paths = wanted
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (paths.length === 0) throw usageError("--pick takes fields: --pick a,b.c");
  return paths;
}

function build(value: unknown, paths: readonly (readonly string[])[]): unknown {
  // A path that ends here takes all of it.
  if (paths.some((p) => p.length === 0)) return value;
  if (Array.isArray(value)) return value.map((v) => build(v, paths));
  if (typeof value !== "object" || value === null) return null;
  const heads = [...new Set(paths.map((p) => p[0]!))];
  return Object.fromEntries(
    heads.map((h) => [
      h,
      Object.hasOwn(value, h)
        ? build(
            (value as Record<string, unknown>)[h],
            paths.filter((p) => p[0] === h).map((p) => p.slice(1)),
          )
        : null,
    ]),
  );
}
