// The one-pager for people who have never heard of diversify: `node apps/web/scripts/one-pager/build.mjs` prints docs/diversify-how-it-works.pdf.
// The pages are pages.mjs; the mascot comes from docs/media/mascot.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "@playwright/test";
import { pages } from "./pages.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../..");
const OUT = path.join(ROOT, "docs/diversify-how-it-works.pdf");
const data = (file, type) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
const font = (subset) => data(createRequire(import.meta.url).resolve(`@fontsource-variable/inter/files/inter-${subset}-wght-normal.woff2`), "font/woff2");

const drawn = pages({
  hello: data(path.join(ROOT, "docs/media/mascot/hello.webp"), "image/webp"),
  rest: data(path.join(ROOT, "docs/media/mascot/rest.webp"), "image/webp"),
  baskets: data(path.join(import.meta.dirname, "baskets.png"), "image/png"),
});
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(`<!doctype html><html lang="en"><title>Diversify: how it works</title><style>
@font-face{font-family:Inter;font-weight:100 900;src:url(${font("latin-ext")})}
@font-face{font-family:Inter;font-weight:100 900;src:url(${font("latin")});unicode-range:U+0000-00FF,U+2000-206F,U+20AC,U+2212}
@page{size:794px 1123px;margin:0}body{margin:0;font-family:Inter,sans-serif}svg{display:block}body>svg{break-after:page}body>svg:last-child{break-after:auto}
</style>${drawn.join("")}</html>`);
await page.evaluate(() => document.fonts.ready);
await page.pdf({ path: OUT, width: "210mm", height: "297mm", printBackground: true, tagged: true });
await browser.close();
console.log(path.relative(ROOT, OUT));
