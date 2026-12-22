import { type CatalogSource, SOURCE_RETRY_NOW_MS, sourceRetryMs } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/** What is remembered of a source's tries since its last good read. */
export interface SourceTry {
  triedAt: string | null;
  failures: number;
  error: string | null;
}

const KEY = "tokens.sourceTries";
const TOLD_KEY = "tokens.told";

/** The failed tries of each catalog source, kept across restarts. When it was last read whole is each source's own date. */
export class SourceTries {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private all(): Partial<Record<CatalogSource, SourceTry>> {
    return this.store.getKv<Partial<Record<CatalogSource, SourceTry>>>(KEY) ?? {};
  }

  get(id: CatalogSource): SourceTry {
    return this.all()[id] ?? { triedAt: null, failures: 0, error: null };
  }

  good(id: CatalogSource): void {
    this.store.setKv(KEY, { ...this.all(), [id]: { triedAt: new Date().toISOString(), failures: 0, error: null } satisfies SourceTry });
  }

  failed(id: CatalogSource, error: string): void {
    const t: SourceTry = { triedAt: new Date().toISOString(), failures: this.get(id).failures + 1, error: error.slice(0, 300) };
    this.store.setKv(KEY, { ...this.all(), [id]: t });
  }

  /** True once per state of `key`: a list read every day must not repeat the same warning every day. Null: nothing to tell now. */
  tell(key: string, state: string | null): boolean {
    const told = this.store.getKv<Record<string, string>>(TOLD_KEY) ?? {};
    if ((told[key] ?? null) === state) return false;
    const { [key]: _, ...rest } = told;
    this.store.setKv(TOLD_KEY, state === null ? rest : { ...rest, [key]: state });
    return state !== null;
  }

  /** When a source that failed may be asked again (ms); null after a good read. `now`: a person asked, or the server just started. */
  retryAt(id: CatalogSource, now = false): number | null {
    const t = this.get(id);
    if (t.failures === 0 || !t.triedAt) return null;
    return Date.parse(t.triedAt) + (now ? SOURCE_RETRY_NOW_MS : sourceRetryMs(t.failures));
  }
}
