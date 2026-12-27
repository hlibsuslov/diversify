// Fetches the logos of the showcase's stocks and funds (src/dev/showcase-tokens.ts) once, into scripts/marks/<symbol>.png, and writes
// where each came from and when to scripts/marks/sources.json. Run it only after a stock or a fund was added:
//
//   node apps/web/scripts/fetch-marks.mjs
//
// A logo is found the way the server finds it (apps/server/src/tokens/icons.ts): by the token's contract, in its issuer's own list. The
// coins and the gold tokens need no file, their marks are drawn from @web3icons/react (scripts/marks.mjs). Nothing here is part of the panel.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { SHOWCASE_TOKENS } from "../src/dev/showcase-tokens.ts";

const OUT = path.join(import.meta.dirname, "marks");
const XSTOCKS = "https://api.xstocks.fi/api/v1/token";
const ONDO = "https://raw.githubusercontent.com/ondoprotocol/ondo-global-markets-token-list/main/tokenlist.json";
const CHAIN_ID = { ethereum: 1, bsc: 56 };
/** The panel draws a mark at 40 px at most, the capture at twice that. */
const SIZE = 96;

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

const xstocks = [];
for (let page = 0, more = true; more; page++) {
  const body = await (await get(`${XSTOCKS}?pageSize=500&page=${page}`)).json();
  xstocks.push(...body.nodes);
  more = body.page.hasNextPage;
}
const ondo = (await (await get(ONDO)).json()).tokens;

const same = (a, b) => a.replace(/^svm:/, "").toLowerCase() === b.toLowerCase();
const LISTED = {
  xstocks: { list: XSTOCKS, logo: (t) => xstocks.find((n) => n.deployments.some((d) => same(d.address, t.address)))?.logo },
  ondo: { list: ONDO, logo: (t) => ondo.find((o) => o.chainId === CHAIN_ID[t.chain] && same(o.address, t.address))?.logoURI },
};

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
const files = {};
for (const token of SHOWCASE_TOKENS.filter((t) => t.stock)) {
  if (files[token.symbol]) continue;
  const { list, logo } = LISTED[token.stock.provider];
  const url = logo(token);
  if (!url?.startsWith("https://")) throw new Error(`${token.symbol} on ${token.chain}: its issuer's list has no logo for ${token.address}`);
  const image = await get(url);
  const type = image.headers.get("content-type") ?? "";
  if (!/^image\/(png|jpeg|webp)\b/.test(type)) throw new Error(`${url}: ${type} is not a picture`);
  const source = `data:${type};base64,${Buffer.from(await image.arrayBuffer()).toString("base64")}`;
  const png = await page.evaluate(
    async ([src, size]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, 0, 0, size, size);
      return canvas.toDataURL("image/png").split(",")[1];
    },
    [source, SIZE],
  );
  await writeFile(path.join(OUT, `${token.symbol}.png`), Buffer.from(png, "base64"));
  files[token.symbol] = { file: `${token.symbol}.png`, logo: url, list };
  console.log(`${token.symbol}  ${url}`);
}
await browser.close();
const note =
  "Logos of tokenized shares and funds, as their issuers publish them, scaled to 96 px. They are trademarks of their owners, shown only to name the asset in the README's pictures, and are not covered by this repository's license.";
await writeFile(path.join(OUT, "sources.json"), `${JSON.stringify({ note, fetchedAt: new Date().toISOString().slice(0, 10), marks: files }, null, 2)}\n`);
