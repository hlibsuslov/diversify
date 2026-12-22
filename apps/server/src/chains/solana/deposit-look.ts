import { findAssociatedTokenPda } from "@solana-program/token";
import { address } from "@solana/kit";

/** The most accounts one getMultipleAccounts call takes. */
export const MULTIPLE_ACCOUNTS_MAX = 100;
/** How long the block a look saw binds the looks and the scan after it; a node that named a block far ahead must not bind them for ever. */
const SLOT_MEMORY_MS = 10_000;

interface Looked {
  slot: bigint;
  /** What each address holds, in its order: anything that changes with a transfer (null: the account does not exist). */
  states: (string | null)[];
}

/**
 * A cheap look at what the deposit wallets hold, to start a scan sooner: one request for up to 100 accounts (more take turns), where a
 * scan costs three and one more per token account. It only says that something changed; what arrived is the scan's to find, and a change
 * this misses (a coin that is no deposit coin, in an account the last scan did not see yet) waits for the scan's own timer.
 */
export class DepositLook {
  private readonly read: (addresses: string[]) => Promise<Looked>;
  private readonly tokenPrograms: readonly string[];
  /** Token accounts each wallet had at its last scan. */
  private readonly accounts = new Map<string, string[]>();
  private mints: string[] = [];
  /** Where a deposit coin would land on a wallet that never held it: a first deposit creates that account. Derived once. */
  private readonly expected = new Map<string, Promise<string[]>>();
  private states = new Map<string, string | null>();
  private turn = 0;
  private newest = { slot: 0n, at: 0 };
  private touched = { slot: 0n, at: 0 };

  constructor(read: (addresses: string[]) => Promise<Looked>, tokenPrograms: readonly string[]) {
    this.read = read;
    this.tokenPrograms = tokenPrograms;
  }

  setMints(mints: string[]): void {
    this.mints = mints;
  }

  setAccounts(wallet: string, accounts: string[]): void {
    this.accounts.set(wallet, accounts);
  }

  /** The block in which the last change was seen: the scan it starts has to read at least that far. Undefined a while later. */
  touchedSlot(): bigint | undefined {
    return Date.now() - this.touched.at < SLOT_MEMORY_MS ? this.touched.slot : undefined;
  }

  /** Whether an account of these wallets changed since the last look at it; the first look at an account only remembers it. */
  async changed(wallets: string[]): Promise<boolean> {
    const lists = await Promise.all(wallets.map(async (w) => [w, ...(this.accounts.get(w) ?? []), ...(await this.expectedOf(w))]));
    const all = [...new Set(lists.flat())];
    if (all.length === 0) return false;
    const kept = new Map<string, string | null>();
    for (const a of all) if (this.states.has(a)) kept.set(a, this.states.get(a)!);
    this.states = kept;
    const from = (this.turn++ % Math.ceil(all.length / MULTIPLE_ACCOUNTS_MAX)) * MULTIPLE_ACCOUNTS_MAX;
    const part = all.slice(from, from + MULTIPLE_ACCOUNTS_MAX);
    const { slot, states } = await this.read(part);
    const now = Date.now();
    // A node behind the one that answered before shows the past: it would look like a change there and another one back.
    if (slot < this.newest.slot && now - this.newest.at < SLOT_MEMORY_MS) return false;
    this.newest = { slot, at: now };
    let changed = false;
    part.forEach((a, i) => {
      const state = states[i] ?? null;
      if (this.states.has(a) && this.states.get(a) !== state) changed = true;
      this.states.set(a, state);
    });
    if (changed) this.touched = { slot, at: now };
    return changed;
  }

  private async expectedOf(wallet: string): Promise<string[]> {
    const lists = await Promise.all(
      this.mints.map((mint) => {
        const key = `${wallet}:${mint}`;
        let found = this.expected.get(key);
        if (!found) {
          found = Promise.all(
            this.tokenPrograms.map(async (tokenProgram) => {
              const [ata] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(mint), tokenProgram: address(tokenProgram) });
              return ata as string;
            }),
          );
          this.expected.set(key, found);
        }
        return found;
      }),
    );
    return lists.flat();
  }
}
