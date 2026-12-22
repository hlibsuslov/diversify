/** The name of a duplicate: the original's with a suffix no other has (compared without case), cut to the longest name allowed. */
export function copyName(name: string, taken: readonly string[], suffix: (n: number) => string, max: number): string {
  const used = new Set(taken.map((x) => x.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const tail = suffix(n);
    const out = `${name.slice(0, max - tail.length).trimEnd()}${tail}`;
    if (!used.has(out.toLowerCase())) return out;
  }
}
