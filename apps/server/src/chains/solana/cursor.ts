import { z } from "zod";

/**
 * Deposit scan position. `sigs` holds, per watched address (the wallet and each of its token
 * accounts), the newest signature already scanned. `height` is the slot the previous scan ran up to:
 * an address that is not in `sigs` yet (a token account opened since) is scanned only above it.
 */
export interface ScanCursor {
  height: bigint;
  sigs: Record<string, string>;
  /**
   * Signatures listed but not retrievable yet (a node that pruned or lags): fetched again on a growing wait, so one transaction no
   * node serves holds up neither the scan of everything after it nor the RPC budget, and its deposit is still found later.
   * `since`: when it was first missed, never before it was made (absent in cursors of older versions).
   */
  retry?: Record<string, { slot: string; attempts: number; nextAt: number; since?: number }>;
  /** Blocks since `height` that no node listed completely yet: looks at every endpoint so far, when the next is due, and since when. */
  gap?: { tries: number; nextAt: number; since?: number };
}

const StoredCursor = z.object({
  v: z.literal(1),
  height: z.string().regex(/^\d+$/),
  sigs: z.record(z.string(), z.string()),
  retry: z
    .record(z.string(), z.object({ slot: z.string().regex(/^\d+$/), attempts: z.number().int(), nextAt: z.number(), since: z.number().optional() }))
    .optional(),
  gap: z.object({ tries: z.number().int(), nextAt: z.number(), since: z.number().optional() }).optional(),
});

export function encodeCursor(cursor: ScanCursor): string {
  const sigs: Record<string, string> = {};
  for (const address of Object.keys(cursor.sigs).sort()) sigs[address] = cursor.sigs[address]!;
  const retry = cursor.retry && Object.keys(cursor.retry).length ? cursor.retry : undefined;
  return JSON.stringify({ v: 1, height: cursor.height.toString(), sigs, ...(retry ? { retry } : {}), ...(cursor.gap ? { gap: cursor.gap } : {}) });
}

export function decodeCursor(text: string): ScanCursor {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Invalid Solana scan cursor");
  }
  const parsed = StoredCursor.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid Solana scan cursor");
  return {
    height: BigInt(parsed.data.height),
    sigs: parsed.data.sigs,
    ...(parsed.data.retry ? { retry: parsed.data.retry } : {}),
    ...(parsed.data.gap ? { gap: parsed.data.gap } : {}),
  };
}
