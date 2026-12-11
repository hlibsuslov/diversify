/** The part of the Web Storage API the helpers below use (window.localStorage in the browser). */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const PREFIX = "diversify";
/** Browser storage keys from before the rename start with the project's former name. Read until 0.4.0. */
const LEGACY_PREFIX = "accrue";

/** The key a setting had before the rename: "diversify-theme" -> "accrue-theme", "diversify.setup.later" -> "accrue.setup.later". */
export function legacyStorageKey(key: string): string {
  if (!key.startsWith(PREFIX)) throw new Error(`${key} does not start with ${PREFIX}`);
  return LEGACY_PREFIX + key.slice(PREFIX.length);
}

/**
 * Reads a browser setting by its key. When only the key from before the rename holds a value, the value moves to the
 * current key and the old key is deleted, so it happens once. The inline script in apps/web/index.html does the same
 * for the theme and privacy mode before the first paint. Callers catch errors: storage can be blocked.
 */
export function readStored(storage: KeyValueStorage, key: string): string | null {
  const value = storage.getItem(key);
  if (value !== null) return value;
  const legacyKey = legacyStorageKey(key);
  const legacy = storage.getItem(legacyKey);
  if (legacy === null) return null;
  storage.setItem(key, legacy);
  storage.removeItem(legacyKey);
  return legacy;
}
