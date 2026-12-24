// The README's pictures, drawn by code: `pnpm diagrams` writes them and their places in README.md, `pnpm diagrams --check` (CI)
// fails when they are older than the code. One module a picture (`draw(theme)`, `alt`); what they say of chains and keys comes from facts.mjs.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as buyPath from "./buy-path.mjs";
import * as howItWorks from "./how-it-works.mjs";
import * as liveTrading from "./live-trading.mjs";
import { THEMES } from "./kit.mjs";

const PICTURES = { "how-it-works": howItWorks, "buy-path": buyPath, "live-trading": liveTrading };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** The README's text with each `<!-- diagram:name -->` block written anew. */
function withPictures(readme) {
  const seen = new Set();
  const out = readme.replace(/<!-- diagram:([\w-]+) -->[\s\S]*?<!-- \/diagram -->/g, (_, name) => {
    const picture = PICTURES[name];
    if (!picture) throw new Error(`README.md asks for a picture "${name}" that scripts/diagrams doesn't draw`);
    seen.add(name);
    return `<!-- diagram:${name} -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/${name}-dark.svg">
  <img alt="${picture.alt.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}" src="docs/media/${name}.svg">
</picture>
<!-- /diagram -->`;
  });
  for (const name of Object.keys(PICTURES)) if (!seen.has(name)) throw new Error(`README.md has no place for the picture "${name}" (<!-- diagram:${name} -->)`);
  return out;
}

const files = new Map();
for (const [name, picture] of Object.entries(PICTURES)) {
  files.set(`docs/media/${name}.svg`, picture.draw(THEMES.light));
  files.set(`docs/media/${name}-dark.svg`, picture.draw(THEMES.dark));
}
files.set("README.md", withPictures(readFileSync(join(ROOT, "README.md"), "utf8")));

const old = [...files].filter(([path, now]) => !existsSync(join(ROOT, path)) || readFileSync(join(ROOT, path), "utf8") !== now);
if (process.argv.includes("--check")) {
  if (old.length > 0) {
    console.error(`Older than the code: ${old.map(([path]) => path).join(", ")}. Run \`pnpm diagrams\`, look at the pictures and commit them.`);
    process.exit(1);
  }
  console.log("The README's pictures are up to date.");
} else {
  for (const [path, now] of old) writeFileSync(join(ROOT, path), now);
  console.log(old.length > 0 ? `written: ${old.map(([path]) => path).join(", ")}` : "nothing changed");
}
