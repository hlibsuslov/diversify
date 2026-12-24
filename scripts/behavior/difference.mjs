/** Where two records part, in words: the first few places of each part of the record, with what came just before in the lists. */
const SHOWN = 3;
const cut = (value, max = 420) => {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "nothing");
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The paths under which two values differ, deepest first found. */
function* paths(a, b, path = "") {
  if (same(a, b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) yield* paths(a[key], b[key], path ? `${path}.${key}` : key);
  } else yield { path, a, b };
}
const inside = (a, b, indent) => {
  const all = [...paths(a, b)];
  const lines = all.slice(0, SHOWN).map((d) => `${indent}${d.path || "(it)"}: ${cut(d.a, 200)} → ${cut(d.b, 200)}`);
  if (all.length > SHOWN) lines.push(`${indent}and ${all.length - SHOWN} more`);
  return lines;
};

const step = (t) => (t ? `${t.at} ms  ${t.what}  ${cut(t.detail ?? "", 240)}` : "the end");

function trace(a, b) {
  const at = a.findIndex((t, i) => !same(t, b[i]));
  const i = at < 0 ? a.length : at;
  const before = a.slice(Math.max(0, i - 3), i).map((t) => `      ${step(t)}`);
  const next = (list) => list.slice(i, i + 3).map((t) => step(t));
  return [`  steps part at ${i} of ${a.length} and ${b.length}:`, ...before, ...next(a).map((l) => `    - ${l}`), ...next(b).map((l) => `    + ${l}`)];
}

export function firstDifferences(a, b) {
  const lines = [];
  if (a.failure !== b.failure) lines.push(`  outcome: ${cut(a.failure)} → ${cut(b.failure)}`);
  if (!same(a.trace, b.trace)) lines.push(...trace(a.trace, b.trace));
  if (!same(a.facts, b.facts)) lines.push("  what it reached:", ...inside(a.facts, b.facts, "    "));
  for (const part of ["calls", "requests"]) if (!same(a[part], b[part])) lines.push(`  ${part}:`, ...inside(a[part], b[part], "    "));
  for (const table of new Set([...Object.keys(a.tables ?? {}), ...Object.keys(b.tables ?? {})])) {
    const [x, y] = [a.tables?.[table] ?? [], b.tables?.[table] ?? []];
    if (!same(x, y)) lines.push(`  table ${table}, ${x.length} → ${y.length} rows:`, ...inside(x, y, "    "));
  }
  const answers = a.api.flatMap((x, i) => (same(x, b.api[i]) ? [] : [[x, b.api[i]]]));
  for (const [x, y] of answers.slice(0, SHOWN)) lines.push(`  ${x.call}:`, ...inside(x, y ?? null, "    "));
  if (answers.length > SHOWN || a.api.length !== b.api.length)
    lines.push(`  API answers that differ: ${answers.length}, ${a.api.length} → ${b.api.length} in all`);
  return lines.join("\n");
}
