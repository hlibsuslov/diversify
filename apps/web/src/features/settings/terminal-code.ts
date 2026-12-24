/** The codes a terminal shows, and the pages that take them: `diversify login` asks for a session, `diversify connect` for a key. */
export type TerminalPage = "terminal" | "connect";

/** The code from the link a terminal prints (`/settings/account#terminal=BCDF-GHJK`, `/settings/integrations#connect=…`), or null. */
export const codeFromHash = (hash: string, page: TerminalPage): string | null =>
  new RegExp(`^#${page}=([A-Z]{4}-[A-Z]{4})$`, "i").exec(hash)?.[1]?.toUpperCase() ?? null;

/** Where a code typed on the other page belongs. */
export const pageFor = (grant: "session" | "key", code: string): string => {
  const letters = code.replace(/[\s-]/g, "").toUpperCase();
  return `${grant === "key" ? "/settings/integrations#connect" : "/settings/account#terminal"}=${letters.slice(0, 4)}-${letters.slice(4)}`;
};
