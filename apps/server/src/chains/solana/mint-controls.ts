import { z } from "zod";
import type { MintControls } from "../types.ts";

/**
 * What a mint's own account says about its issuer's hold on it, from the RPC's parsed answer (`jsonParsed`). Token-2022 keeps the
 * permanent delegate, the pause switch, the display multiplier and the metadata in extensions; the classic program has none.
 * Shapes as api.mainnet-beta.solana.com answered them on 2026-12-25 (test/fixtures/backpack).
 */

const Int = z.union([z.number(), z.bigint()]).transform(Number);
const Mint = z.object({
  parsed: z.object({
    type: z.literal("mint"),
    info: z.looseObject({
      decimals: Int,
      freezeAuthority: z.string().nullable(),
      extensions: z.array(z.looseObject({ extension: z.string(), state: z.unknown().optional() })).optional(),
    }),
  }),
});
const Positive = z
  .union([z.string().min(1), z.number()])
  .transform(Number)
  .pipe(z.number().positive());
const Scaled = z.looseObject({ multiplier: Positive, newMultiplier: Positive, newMultiplierEffectiveTimestamp: Int });
const Delegate = z.looseObject({ delegate: z.string().nullable() });
const Pausable = z.looseObject({ authority: z.string().nullable(), paused: z.boolean() });
const Metadata = z.looseObject({ symbol: z.string() });

/** Null: not a mint. A pause extension that can't be read counts as paused: an unreadable halt never reads as trading. */
export function readMintControls(data: unknown, token2022: boolean, now = Date.now()): MintControls | null {
  const mint = Mint.safeParse(data);
  if (!mint.success) return null;
  const { info } = mint.data.parsed;
  const ext = new Map((info.extensions ?? []).map((e) => [e.extension, e.state]));
  const scaled = Scaled.safeParse(ext.get("scaledUiAmountConfig"));
  const delegate = Delegate.safeParse(ext.get("permanentDelegate"));
  const pausable = ext.has("pausableConfig") ? Pausable.safeParse(ext.get("pausableConfig")) : null;
  const metadata = Metadata.safeParse(ext.get("tokenMetadata"));
  const at = scaled.success ? scaled.data.newMultiplierEffectiveTimestamp * 1000 : 0;
  return {
    token2022,
    decimals: info.decimals,
    freezeAuthority: info.freezeAuthority,
    permanentDelegate: delegate.success ? delegate.data.delegate : null,
    pauseAuthority: pausable?.success ? pausable.data.authority : null,
    paused: pausable === null ? false : !pausable.success || pausable.data.paused,
    symbol: metadata.success ? metadata.data.symbol : null,
    multiplier: scaled.success ? { current: now >= at ? scaled.data.newMultiplier : scaled.data.multiplier, next: scaled.data.newMultiplier, at } : null,
  };
}
