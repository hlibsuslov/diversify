/**
 * The `diversify` command as a package for another computer (ADR 0030): the CLI and its MCP server in one file without dependencies or
 * install scripts, made from the same commit as the panel that serves it. `npm install -g <engine>/cli/diversify.tgz` installs it.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, type Rolldown } from "vite";

const at = (path: string) => resolve(import.meta.dirname, path);
const read = (path: string) => readFileSync(at(path), "utf8");
const BUNDLE = "diversify.mjs";
const LICENSES = "licenses.md";

async function bundle(): Promise<{ code: string; licenses: string }> {
  const built = (await build({
    configFile: false,
    root: at("../mcp"),
    logLevel: "warn",
    ssr: { noExternal: true },
    build: {
      ssr: at("../mcp/src/cli.ts"),
      target: "node24",
      write: false,
      // Minified, so that no comment names a path of the machine that built it.
      minify: true,
      sourcemap: false,
      license: { fileName: LICENSES },
      rolldownOptions: { output: { entryFileNames: BUNDLE, codeSplitting: false } },
    },
  })) as Rolldown.RolldownOutput;
  const code = built.output.find((o) => o.type === "chunk" && o.isEntry);
  const licenses = built.output.find((o) => o.fileName === LICENSES);
  if (code?.type !== "chunk" || licenses?.type !== "asset") throw new Error("The command was not bundled.");
  return { code: code.code, licenses: String(licenses.source) };
}

/** One file of a tar archive (POSIX ustar): a header of 512 bytes, then the content filled up to the next 512. No owner and no time. */
function tarFile(name: string, text: string, mode: number): Buffer {
  const content = Buffer.from(text);
  const header = Buffer.alloc(512);
  const field = (value: string, from: number) => header.write(value, from, "ascii");
  const octal = (value: number, from: number, length: number) => field(value.toString(8).padStart(length - 1, "0"), from);
  field(name, 0);
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(content.length, 124, 12);
  octal(0, 136, 12);
  field("        ", 148);
  field("0", 156);
  field("ustar\u000000", 257);
  octal(
    header.reduce((sum, byte) => sum + byte, 0),
    148,
    7,
  );
  return Buffer.concat([header, content, Buffer.alloc((512 - (content.length % 512)) % 512)]);
}

export async function packCli(): Promise<Buffer> {
  const { code, licenses } = await bundle();
  const { version, license } = JSON.parse(read("../../package.json")) as { version: string; license: string };
  // npm forgets that a global package came from an address: `npm update -g` would take whatever the public registry has under its name. Nobody
  // can put this one there: a new package may have no capital letters (docs.npmjs.com, package.json, read 2026-12-27).
  const pkg = { name: "Diversify-CLI", version, license, type: "module", bin: { diversify: BUNDLE }, engines: { node: ">=24" } };
  const files: [string, string, number][] = [
    ["package.json", `${JSON.stringify(pkg, null, 2)}\n`, 0o644],
    [BUNDLE, code, 0o755],
    ["LICENSE", `${read("../../LICENSE")}\n${licenses}`, 0o644],
  ];
  // Two empty blocks end the archive.
  return gzipSync(Buffer.concat([...files.map(([name, text, mode]) => tarFile(`package/${name}`, text, mode)), Buffer.alloc(1024)]));
}

if (import.meta.main) {
  const to = at("dist/cli/diversify.tgz");
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, await packCli());
}
