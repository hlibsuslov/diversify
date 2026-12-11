/** Integer base-unit amounts travel as decimal strings; these helpers convert for display and input. */

export function formatUnits(value: string | bigint, decimals: number, maxFraction = 6): string {
  const v = typeof value === "bigint" ? value : BigInt(value || "0");
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const fraction = (abs % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${wholeStr}${fraction ? `.${fraction}` : ""}`;
}

export function parseUnits(input: string, decimals: number): bigint {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") throw new Error(`Invalid amount: ${input}`);
  const [whole = "0", fraction = ""] = s.split(".");
  if (fraction.length > decimals) throw new Error(`Too many decimal places (max ${decimals})`);
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0") || "0");
}

/** Convert base units to a float for USD math and charts only. Never use the result to build a transaction. */
export function toFloat(value: string | bigint, decimals: number): number {
  const v = typeof value === "bigint" ? value : BigInt(value || "0");
  const base = 10n ** BigInt(decimals);
  return Number(v / base) + Number(v % base) / Number(base);
}

/** amount * bps / 10000, rounded down. */
export function applyBps(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps)) / 10_000n;
}
