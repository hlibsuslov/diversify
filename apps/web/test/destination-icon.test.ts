import { DESTINATION_GLYPHS, DESTINATION_TONES, DestinationIcon, destinationImageBytes, destinationImageProblem } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { drawableIcon, GLYPH_ICON, monogram, squareCrop, TONE_CLASS } from "../src/lib/destination-icon";

const url = (type: string, bytes: number[]) => `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46];
const WEBP = [0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50];

describe("destination icon", () => {
  it("has a glyph and a tone class for every preset", () => {
    for (const g of DESTINATION_GLYPHS) expect(GLYPH_ICON[g]).toBeDefined();
    for (const t of DESTINATION_TONES) expect(TONE_CLASS[t]).toMatch(new RegExp(`bg-tone-${t}-soft text-tone-${t}`));
  });

  it("takes the first whole character of a name as the monogram", () => {
    expect(monogram("  cold storage")).toBe("C");
    expect(monogram("їжак")).toBe("Ї");
    expect(monogram("🧊 Ice")).toBe("🧊");
    expect(monogram("   ")).toBe("?");
  });

  it("cuts the centred square", () => {
    expect(squareCrop(300, 200)).toEqual({ x: 50, y: 0, size: 200 });
    expect(squareCrop(120, 301)).toEqual({ x: 0, y: 90, size: 120 });
    expect(squareCrop(64, 64)).toEqual({ x: 0, y: 0, size: 64 });
  });

  it("accepts PNG, JPEG and WebP whose bytes match the declared type", () => {
    expect(destinationImageProblem(url("png", PNG))).toBeNull();
    expect(destinationImageProblem(url("jpeg", JPEG))).toBeNull();
    expect(destinationImageProblem(url("webp", WEBP))).toBeNull();
    expect(destinationImageBytes(url("png", PNG))).toBe(PNG.length);
  });

  it("refuses SVG, mismatched bytes, broken base64 and oversize pictures", () => {
    expect(destinationImageProblem(`data:image/svg+xml;base64,${btoa("<svg/>")}`)).toBe("format");
    expect(destinationImageProblem(url("jpeg", PNG))).toBe("format");
    expect(destinationImageProblem(url("webp", PNG))).toBe("format");
    expect(destinationImageProblem("data:image/png;base64,iVBORw0KGgo")).toBe("format");
    expect(destinationImageProblem(url("png", [...PNG, ...new Array(12 * 1024).fill(0)]))).toBe("too_large");
    expect(DestinationIcon.safeParse({ kind: "image", data: `data:image/svg+xml;base64,${btoa("<svg/>")}` }).success).toBe(false);
    expect(DestinationIcon.safeParse({ kind: "glyph", glyph: "skull", tone: "blue" }).success).toBe(false);
  });

  it("draws only an icon the shared schema accepts; anything else falls back to the monogram", () => {
    const glyph = { kind: "glyph", glyph: "snowflake", tone: "teal" } as const;
    const image = { kind: "image", data: url("png", PNG) } as const;
    expect(drawableIcon(glyph)).toEqual(glyph);
    expect(drawableIcon(image)).toEqual(image);
    expect(drawableIcon(null)).toBeNull();
    expect(drawableIcon(undefined)).toBeNull();
    expect(drawableIcon({ kind: "glyph", glyph: "skull", tone: "teal" })).toBeNull();
    expect(drawableIcon({ kind: "glyph", glyph: "snowflake", tone: "pink" })).toBeNull();
    expect(drawableIcon({ kind: "image", data: "javascript:alert(1)" })).toBeNull();
    expect(drawableIcon({ kind: "image", data: "https://example.com/a.png" })).toBeNull();
    expect(drawableIcon({ kind: "image", data: `data:image/svg+xml;base64,${btoa("<svg/>")}` })).toBeNull();
    expect(drawableIcon({ kind: "emoji", value: "x" })).toBeNull();
  });
});
