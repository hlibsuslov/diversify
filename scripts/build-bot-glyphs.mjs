// Writes apps/server/src/notify/glyphs.json: the outlines the Telegram bot's picture is drawn with (Inter, the panel's font, SIL OFL 1.1,
// and the logo). Run by hand when the characters or the logo change; its tools are not dependencies of the project:
//   npm i --prefix <dir> fontkit@2 svgpath@2 wawoff2@2 && node scripts/build-bot-glyphs.mjs <dir>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const tools = createRequire(join(resolve(process.argv[2]), "package.json"));
const fontkit = tools("fontkit");
const svgpath = tools("svgpath");
const { decompress } = tools("wawoff2");
const root = join(import.meta.dirname, "..");
const CHARS = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), "·", "…", "−", "–", "≥"];
const EM = 1000;

const round = (n) => Math.round(n);
const woff2 = readFileSync(join(root, "apps/web/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"));
// fontkit can't make a weight of a font that is still compressed.
const font = fontkit.create(Buffer.from(await decompress(woff2)));
function weight(wght) {
  const f = font.getVariation({ wght });
  const k = EM / f.unitsPerEm;
  const out = {};
  for (const c of CHARS) {
    if (!f.hasGlyphForCodePoint(c.codePointAt(0))) continue;
    const g = f.glyphForCodePoint(c.codePointAt(0));
    const d = g.path.commands
      .map(
        ({ command, args }) =>
          ({ moveTo: "M", lineTo: "L", quadraticCurveTo: "Q", bezierCurveTo: "C", closePath: "Z" })[command] + args.map((a) => round(a * k)).join(" "),
      )
      .join("");
    out[c] = [round(g.advanceWidth * k), d];
  }
  return out;
}

const svg = readFileSync(join(root, "docs/media/logo.svg"), "utf8");
const shapes = [...svg.matchAll(/<polygon points="([^"]+)"|<path d="([^"]+)"/g)].map((m) => (m[2] ? m[2] : `M${m[1]}Z`));
const logo = shapes
  .map((d) => {
    let s = "";
    svgpath(d)
      .translate(-80, -238)
      .abs()
      .unshort()
      .iterate(([cmd, ...a], _i, x, y) => {
        const abs = cmd === "H" ? ["L", a[0], y] : cmd === "V" ? ["L", x, a[0]] : [cmd, ...a];
        s += abs[0].toUpperCase() + abs.slice(1).map(round).join(" ");
      });
    return s;
  })
  .join("");

const file = join(root, "apps/server/src/notify/glyphs.json");
writeFileSync(file, `${JSON.stringify({ em: EM, medium: weight(500), bold: weight(700), logo: { width: 1094, height: 610, path: logo } })}\n`);
console.log(`${file}: now run "pnpm exec biome format --write" on it`);
