import type { Figure } from "./mascot-play";

/** What the figure does when a request has succeeded: always the same, or by what was sent. `null`: nothing, also when it fails. */
export type Answers<V = never> = Figure | ((sent: V) => Figure | null);

/** Something was switched on or saved, or it was switched off or removed. */
export const turned = (on: boolean | undefined): Figure => (on === false ? "shrug" : "nod");

/** What is to be done once `sent` has succeeded. */
export const wantedOf = (answers: Answers | undefined, sent: unknown): Figure | null =>
  typeof answers === "function" ? (answers as (sent: unknown) => Figure | null)(sent) : (answers ?? null);

/** A refusal that something else already shows: the window that asked for the password, the sign-in or the vault's page that comes instead. */
const told = (error: unknown) => {
  const { status, code } = (error ?? {}) as { status?: number; code?: string };
  return code === "wrong_password" || status === 401 || status === 423;
};

/** What it does about a request that is over. `wanted` is what `answers` said when it was sent. */
export function answerTo(wanted: Figure | null, outcome: { ok: true } | { ok: false; error: unknown }): Figure | null {
  if (!wanted || outcome.ok) return wanted;
  return told(outcome.error) ? null : "sad";
}
