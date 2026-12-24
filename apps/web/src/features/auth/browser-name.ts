/** "Chrome" and "Windows" from a User-Agent, for telling one's own browsers apart. Order matters: most of them claim to be Chrome or Safari. */
const BROWSERS: [RegExp, string][] = [
  [/^diversify-cli\b/, "diversify CLI"],
  [/MetaMaskMobile/, "MetaMask"],
  [/Phantom\//, "Phantom"],
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\//, "Opera"],
  [/(Firefox|FxiOS)\//, "Firefox"],
  [/(Chrome|CriOS)\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPad|iPod/, "iOS"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X/, "macOS"],
  [/Linux/, "Linux"],
];
const match = (list: [RegExp, string][], ua: string) => list.find(([re]) => re.test(ua))?.[1] ?? null;

export function browserName(userAgent: string | null): { browser: string | null; system: string | null; phone: boolean } {
  const ua = userAgent ?? "";
  const system = match(SYSTEMS, ua);
  return { browser: match(BROWSERS, ua), system, phone: system === "iOS" || system === "Android" };
}
