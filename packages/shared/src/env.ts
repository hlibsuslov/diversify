/**
 * Environment variables are named DIVERSIFY_*. Until LEGACY_ENV_UNTIL the project's former names (ACCRUE_*) still
 * work, so an existing `.env` or `docker-compose.yml` keeps running after an upgrade.
 */
export const ENV_PREFIX = "DIVERSIFY_";
export const LEGACY_ENV_PREFIX = "ACCRUE_";
/** The release that stops reading the former names. */
export const LEGACY_ENV_UNTIL = "0.4.0";

export type Env = Record<string, string | undefined>;

/** The former name of a variable: DIVERSIFY_PORT -> ACCRUE_PORT. */
export function legacyEnvName(name: string): string {
  if (!name.startsWith(ENV_PREFIX)) throw new Error(`${name} does not start with ${ENV_PREFIX}`);
  return LEGACY_ENV_PREFIX + name.slice(ENV_PREFIX.length);
}

/** One variable by its current name, falling back to the former one. Conflicts are caught by resolveEnv at start-up. */
export function envValue(env: Env, name: string): string | undefined {
  return env[name] ?? env[legacyEnvName(name)];
}

/** Values that may carry a credential (API keys, secret files, RPC URLs with a key in them) are never printed. */
function shown(name: string, value: string): string {
  return /_API_KEY$|_FILE$|_RPC_/.test(name) ? `${name} (set)` : `${name}=${JSON.stringify(value)}`;
}

/** Both names of a variable are set to different values: the server refuses to guess which one is meant. */
export class EnvConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvConflictError";
  }
}

export interface ResolvedEnv<K extends string> {
  /** Every requested variable by its current name: the current name's value, else the former name's. */
  values: Partial<Record<K, string>>;
  /** One line per former name in use, for a single warning at start-up. */
  deprecated: string[];
}

/**
 * Reads each variable as DIVERSIFY_X first and ACCRUE_X second. Both set to the same value (trimmed): the current
 * name is used, silently. Both set to different values: EnvConflictError naming both, with secrets masked.
 */
export function resolveEnv<K extends string>(names: readonly K[], env: Env): ResolvedEnv<K> {
  const values: Partial<Record<K, string>> = {};
  const deprecated: string[] = [];
  const conflicts: string[] = [];
  for (const name of names) {
    const legacy = legacyEnvName(name);
    const current = env[name];
    const former = env[legacy];
    if (former === undefined) {
      if (current !== undefined) values[name] = current;
    } else if (current === undefined) {
      values[name] = former;
      deprecated.push(`${legacy} is deprecated, use ${name} (support ends in ${LEGACY_ENV_UNTIL})`);
    } else if (current.trim() === former.trim()) {
      values[name] = current;
    } else {
      conflicts.push(`${shown(name, current)} and ${shown(legacy, former)} differ`);
    }
  }
  if (conflicts.length > 0) {
    throw new EnvConflictError(
      `Conflicting settings: ${conflicts.join("; ")}. ${LEGACY_ENV_PREFIX}* are the former names of ${ENV_PREFIX}*: ` +
        `set each value once, under the ${ENV_PREFIX} name (see UPGRADING.md).`,
    );
  }
  return { values, deprecated };
}
