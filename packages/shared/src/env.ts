/**
 * Environment variables are named DIVERSIFY_*. Up to 0.2.x the project had another name and they were ACCRUE_*. A former name that is still set
 * is refused, never skipped: it may hold a limit, the networks to buy on or where the wallets are.
 */
const PREFIX = "DIVERSIFY_";
const FORMER_PREFIX = "ACCRUE_";

export type Env = Record<string, string | undefined>;

/** A variable is still set under its former name: nothing starts until it is renamed. */
export class FormerEnvError extends Error {
  constructor(names: readonly string[]) {
    const renamed = names.map((name) => `${FORMER_PREFIX}${name.slice(PREFIX.length)} is now ${name}`);
    super(
      `Former setting names: ${renamed.join("; ")}. The ${FORMER_PREFIX}* names are not read since 0.4.0, so nothing was started. Rename each where you set it, ` +
        `or remove it where the ${PREFIX} name is set as well (see UPGRADING.md).`,
    );
    this.name = "FormerEnvError";
  }
}

/** The variables asked for, by name. Throws FormerEnvError, which names variables and never shows a value: it may be a key. */
export function readEnv<K extends string>(names: readonly K[], env: Env): Partial<Record<K, string>> {
  const former = names.filter((name) => env[FORMER_PREFIX + name.slice(PREFIX.length)] !== undefined);
  if (former.length > 0) throw new FormerEnvError(former);
  return Object.fromEntries(names.filter((name) => env[name] !== undefined).map((name) => [name, env[name]])) as Partial<Record<K, string>>;
}
