import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

/** A file this small gains nothing from it. */
const MIN_BYTES = 1024;

/** Leaves a .br and a .gz beside each script and style of the build: the server sends them as they are (apps/server/src/api/http.ts). */
export function compressAssets(): Plugin {
  return {
    name: "compress-assets",
    apply: "build",
    writeBundle: {
      sequential: true,
      async handler({ dir }) {
        const assets = path.join(dir!, "assets");
        const files = (await readdir(assets)).filter((f) => /\.(js|css|svg)$/.test(f));
        await Promise.all(
          files.map(async (name) => {
            const file = path.join(assets, name);
            const raw = await readFile(file);
            if (raw.length < MIN_BYTES) return;
            const br = await promisify(brotliCompress)(raw, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
            await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, await promisify(gzip)(raw, { level: 9 }))]);
          }),
        );
      },
    },
  };
}
