import { z } from "zod";

/**
 * The small picture an address-book destination may carry, so a send-to address is recognised at a glance: one of a fixed
 * set of glyphs on one of a fixed set of tones, or a tiny raster picture the owner uploaded. Never SVG (it can carry script).
 */

export const DESTINATION_GLYPHS = [
  "wallet",
  "vault",
  "landmark",
  "building",
  "piggy-bank",
  "briefcase",
  "home",
  "user",
  "users",
  "shield",
  "snowflake",
  "flame",
  "star",
  "gem",
  "coins",
  "rocket",
] as const;
export const DestinationGlyph = z.enum(DESTINATION_GLYPHS);
export type DestinationGlyph = z.infer<typeof DestinationGlyph>;

export const DESTINATION_TONES = ["neutral", "blue", "green", "amber", "red", "violet", "teal", "slate"] as const;
export const DestinationTone = z.enum(DESTINATION_TONES);
export type DestinationTone = z.infer<typeof DestinationTone>;

/** Largest decoded picture the server keeps: a 64×64 WebP or PNG is far below it. */
export const DESTINATION_IMAGE_MAX_BYTES = 12 * 1024;
/** The data URL of a picture at the size limit: the prefix and the base64 of 12 KB. */
const MAX_DATA_URL_CHARS = "data:image/jpeg;base64,".length + Math.ceil(DESTINATION_IMAGE_MAX_BYTES / 3) * 4;
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

export const DestinationImageData = z.string().max(MAX_DATA_URL_CHARS).regex(IMAGE_DATA_URL, "Expected a PNG, JPEG or WebP data URL");

export const DestinationIcon = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("glyph"), glyph: DestinationGlyph, tone: DestinationTone }),
  z.object({ kind: z.literal("image"), data: DestinationImageData }),
]);
export type DestinationIcon = z.infer<typeof DestinationIcon>;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The first bytes of a base64 string (enough for a file signature), without a platform decoder. */
function leadingBytes(base64: string, count: number): number[] {
  const out: number[] = [];
  let bits = 0;
  let acc = 0;
  for (const ch of base64) {
    if (ch === "=" || out.length >= count) break;
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return out;
}

const startsWith = (bytes: number[], sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
const SIGNATURE: Record<string, (b: number[]) => boolean> = {
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  // "RIFF" <size> "WEBP"
  webp: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8),
};

/** Size in bytes of what a data URL decodes to, or null when it is not a picture data URL this app accepts. */
export function destinationImageBytes(data: string): number | null {
  const m = IMAGE_DATA_URL.exec(data);
  if (!m) return null;
  const b64 = m[2]!;
  if (b64.length % 4 !== 0) return null;
  return (b64.length / 4) * 3 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
}

/**
 * Why an uploaded picture can't be kept, or null when it can: the data URL must be well-formed base64 of a PNG, JPEG or WebP
 * whose first bytes match the type it declares, and no larger than DESTINATION_IMAGE_MAX_BYTES once decoded.
 */
export function destinationImageProblem(data: string): "format" | "too_large" | null {
  const size = destinationImageBytes(data);
  if (size === null || size === 0) return "format";
  if (size > DESTINATION_IMAGE_MAX_BYTES) return "too_large";
  const [, type, b64] = IMAGE_DATA_URL.exec(data)!;
  return SIGNATURE[type!]!(leadingBytes(b64!, 12)) ? null : "format";
}
