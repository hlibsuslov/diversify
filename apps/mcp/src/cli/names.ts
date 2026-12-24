import type { Tool } from "../toolkit.ts";

/** get_strategy_readiness -> get-strategy-readiness: a tool's command, the same name MCP clients see. */
export const commandOf = (toolName: string): string => toolName.replaceAll("_", "-");

/** percentBps -> percent-bps: an argument's option. */
export const optionOf = (field: string): string => field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** A command as typed: kebab-case, or the tool's own name. */
export const findTool = (tools: readonly Tool[], typed: string): Tool | undefined => tools.find((t) => t.name === typed || commandOf(t.name) === typed);

/** Edits between two words, a swap of neighbours counted as one (get-overveiw is one slip away from get-overview). */
function distance(a: string, b: string): number {
  const rows: number[][] = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, row[j - 1]! + 1, rows[i - 1]![j - 1]! + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      row.push(best);
    }
    rows.push(row);
  }
  return rows[a.length]![b.length]!;
}

/** Up to three names close to what was typed: a slip of a few letters, or the typed word inside the name. */
export function similar(typed: string, names: readonly string[]): string[] {
  const word = typed.toLowerCase().slice(0, 60);
  const slack = Math.max(1, Math.floor(word.length / 3));
  return names
    .map((name) => ({ name, d: distance(word, name) }))
    .filter(({ name, d }) => d <= slack || (word.length >= 4 && name.includes(word)))
    .sort((x, y) => x.d - y.d || x.name.localeCompare(y.name))
    .slice(0, 3)
    .map(({ name }) => name);
}

export const suggestion = (typed: string, names: readonly string[], prefix = ""): string => {
  const close = similar(typed, names);
  return close.length > 0 ? ` Did you mean ${close.map((n) => prefix + n).join(", ")}?` : "";
};
