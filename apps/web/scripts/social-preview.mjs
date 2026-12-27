// The picture GitHub shows when the repository is shared: `node apps/web/scripts/social-preview.mjs` writes docs/media/social-preview.png (1280 x 640).
// The panel in it is docs/media/framed/home.png, so capture-screens.mjs goes first. GitHub takes the file by hand (docs/RELEASING.md).
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "@playwright/test";

const MEDIA = path.resolve(import.meta.dirname, "../../../docs/media");
const data = (file, type) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
const inter = createRequire(import.meta.url).resolve("@fontsource-variable/inter/files/inter-latin-wght-normal.woff2");

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
await page.setContent(`<!doctype html><style>
@font-face{font-family:Inter;font-weight:100 900;src:url(${data(inter, "font/woff2")})}
body{margin:0;width:1280px;height:640px;overflow:hidden;position:relative;background:#f4f7fd;font-family:Inter,sans-serif;color:#0f1420}
.mascot{position:absolute;left:52px;top:86px;width:240px}
h1{position:absolute;left:74px;top:334px;margin:0;font-size:84px;line-height:1;letter-spacing:-3px;font-weight:700}
p{position:absolute;left:77px;top:438px;margin:0;font-size:29px;line-height:38px;font-weight:500;color:#465066}
.panel{position:absolute;left:470px;top:70px;width:1000px}
</style>
<img class="mascot" src="${data(path.join(MEDIA, "mascot/hello.webp"), "image/webp")}" alt="">
<h1>diversify</h1><p>Self-hosted DCA into<br>crypto and stock baskets</p>
<img class="panel" src="${data(path.join(MEDIA, "framed/home.png"), "image/png")}" alt="">`);
await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
await page.screenshot({ path: path.join(MEDIA, "social-preview.png") });
await browser.close();
