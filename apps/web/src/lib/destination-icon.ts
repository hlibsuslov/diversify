import {
  BriefcaseIcon,
  Building2Icon,
  CoinsIcon,
  FlameIcon,
  GemIcon,
  HouseIcon,
  LandmarkIcon,
  type LucideIcon,
  PiggyBankIcon,
  RocketIcon,
  ShieldIcon,
  SnowflakeIcon,
  StarIcon,
  UserIcon,
  UsersIcon,
  VaultIcon,
  WalletIcon,
} from "lucide-react";
import { DestinationIcon, type DestinationGlyph, type DestinationTone, destinationImageProblem } from "@diversify/shared";

export const GLYPH_ICON: Record<DestinationGlyph, LucideIcon> = {
  wallet: WalletIcon,
  vault: VaultIcon,
  landmark: LandmarkIcon,
  building: Building2Icon,
  "piggy-bank": PiggyBankIcon,
  briefcase: BriefcaseIcon,
  home: HouseIcon,
  user: UserIcon,
  users: UsersIcon,
  shield: ShieldIcon,
  snowflake: SnowflakeIcon,
  flame: FlameIcon,
  star: StarIcon,
  gem: GemIcon,
  coins: CoinsIcon,
  rocket: RocketIcon,
};

/** A glyph on its tint: the pairs are tokens in index.css, AA in both themes. */
export const TONE_CLASS: Record<DestinationTone, string> = {
  neutral: "bg-tone-neutral-soft text-tone-neutral",
  blue: "bg-tone-blue-soft text-tone-blue",
  green: "bg-tone-green-soft text-tone-green",
  amber: "bg-tone-amber-soft text-tone-amber",
  red: "bg-tone-red-soft text-tone-red",
  violet: "bg-tone-violet-soft text-tone-violet",
  teal: "bg-tone-teal-soft text-tone-teal",
  slate: "bg-tone-slate-soft text-tone-slate",
};

/**
 * The icon as this app can draw it, or null for the monogram: a picture only when its data is a data URL the shared schema
 * accepts, a glyph only on a known glyph and tone. Anything else (a newer or older server, damaged data) falls back.
 */
export function drawableIcon(icon: unknown): DestinationIcon | null {
  if (icon == null) return null;
  const parsed = DestinationIcon.safeParse(icon);
  return parsed.success ? parsed.data : null;
}

/** The first character of a name, for an entry without an icon (a whole emoji or letter, never half of one). */
export function monogram(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

/** The centred square of a picture: what an uploaded picture is cut to before it is scaled down. */
export function squareCrop(width: number, height: number): { x: number; y: number; size: number } {
  const size = Math.min(width, height);
  return { x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), size };
}

/** Pictures larger than this are refused before they are read: the result is 64 px anyway. */
export const UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
const ICON_PX = 64;

export type UploadProblem = "type" | "too_big" | "unreadable" | "too_large";

/**
 * Turns a chosen file into the data URL the server keeps: cut to its centred square, drawn at 64×64 and encoded again, which also
 * drops whatever metadata the file carried. WebP where the browser can write it, else PNG, else JPEG on white.
 */
export async function encodeUpload(file: File): Promise<{ data: string } | { problem: UploadProblem }> {
  if (!(UPLOAD_TYPES as readonly string[]).includes(file.type)) return { problem: "type" };
  if (file.size > UPLOAD_MAX_BYTES) return { problem: "too_big" };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { problem: "unreadable" };
  }
  const crop = squareCrop(bitmap.width, bitmap.height);
  const draw = (background: string | null) => {
    const canvas = document.createElement("canvas");
    canvas.width = ICON_PX;
    canvas.height = ICON_PX;
    const ctx = canvas.getContext("2d")!;
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, ICON_PX, ICON_PX);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, crop.x, crop.y, crop.size, crop.size, 0, 0, ICON_PX, ICON_PX);
    return canvas;
  };
  const clear = draw(null);
  const candidates = [clear.toDataURL("image/webp", 0.85), clear.toDataURL("image/png"), draw("#ffffff").toDataURL("image/jpeg", 0.85)];
  bitmap.close();
  // A browser that can't write a type silently gives PNG instead: the prefix tells which one came back.
  const data = candidates.find((d) => destinationImageProblem(d) === null);
  if (data) return { data };
  return { problem: candidates.some((d) => destinationImageProblem(d) === "too_large") ? "too_large" : "unreadable" };
}
