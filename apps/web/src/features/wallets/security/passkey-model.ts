/** Passkey list helpers: telling devices apart when they share a name. */

/** The tail of a credential id, short enough to read and long enough to tell two keys apart. */
export const credentialTail = (id: string): string => id.slice(-6);

/**
 * Ids of passkeys whose name (trimmed, case-insensitive) is shared with another one in the list. Those rows also show the
 * credential id tail, so "YubiKey" and "YubiKey" can be told apart before one of them is removed.
 */
export function sharedNameIds(list: readonly { id: string; name: string }[]): Set<string> {
  const byName = new Map<string, string[]>();
  for (const p of list) {
    const key = p.name.trim().toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), p.id]);
  }
  return new Set([...byName.values()].filter((ids) => ids.length > 1).flat());
}
