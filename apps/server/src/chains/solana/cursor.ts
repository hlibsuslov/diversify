import { z } from "zod";

/**
 * Deposit scan position. `sigs` holds, per watched address (the wallet and each of its token
 * accounts), the newest signature already scanned. `height` is the slot the previous scan ran up to:
 * an address that is not in `sigs` yet (a token account opened since) is scanned only above it.
 */
export interface ScanCursor {
  height: bigint;
  sigs: Record<string, string>;
}

const StoredCursor = z.object({
  v: z.literal(1),
  height: z.string().regex(/^\d+$/),
  sigs: z.record(z.string(), z.string()),
});

export function encodeCursor(cursor: ScanCursor): string {
  const sigs: Record<string, string> = {};
  for (const address of Object.keys(cursor.sigs).sort()) sigs[address] = cursor.sigs[address]!;
  return JSON.stringify({ v: 1, height: cursor.height.toString(), sigs });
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
  return { height: BigInt(parsed.data.height), sigs: parsed.data.sigs };
}
