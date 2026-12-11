// Pins apps/server/src/chains/evm/vault-abi.ts to a release of hlibsuslov/diversify-vaults.
//
//   node scripts/sync-vault-abi.mjs <tag>      download vault-abi.ts and manifest.json of the release, check them, write
//   node scripts/sync-vault-abi.mjs --check    check that the pinned file is exactly the release file its header names
//
// The pinned file is two header lines followed by the release's vault-abi.ts byte for byte, so the sha256 in the header
// can be checked offline (--check, run by the server tests) and against the release's manifest.json.
// Options for tests and offline use: --from <dir> reads the two files from a directory instead of the release,
// --out <file> (sync) or --file <file> (check) replaces the default path.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "hlibsuslov/diversify-vaults";
const ASSETS = ["vault-abi.ts", "manifest.json"];
const DEFAULT_TARGET = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/server/src/chains/evm/vault-abi.ts");
const TAG = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const HEADER = /^\/\/ Generated in hlibsuslov\/diversify-vaults (\S+) \(([0-9a-f]{40})\), sha256 ([0-9a-f]{64})\.$/;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fail(message) {
  console.error(`sync-vault-abi: ${message}`);
  process.exit(1);
}

function option(args, name) {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) fail(`${name} needs a value`);
  args.splice(at, 2);
  return value;
}

function headerFor(tag, commit, hash) {
  return (
    `// Generated in ${REPO} ${tag} (${commit}), sha256 ${hash}.\n` +
    `// Do not edit by hand. Update with: pnpm sync:vault-abi <tag>\n`
  );
}

/** Splits a pinned file into its header fields and the release file it carries. */
function parsePinned(text) {
  const first = text.indexOf("\n");
  const second = text.indexOf("\n", first + 1);
  if (first === -1 || second === -1) return null;
  const match = HEADER.exec(text.slice(0, first));
  if (!match) return null;
  const [, tag, commit, hash] = match;
  if (text.slice(0, second + 1) !== headerFor(tag, commit, hash)) return null;
  return { tag, commit, hash, release: text.slice(second + 1) };
}

function check(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    fail(`cannot read ${file}: ${error.message}`);
  }
  const pinned = parsePinned(text);
  if (!pinned) {
    fail(`${file} has no valid pin header; restore it with: pnpm sync:vault-abi <tag>`);
  }
  const actual = sha256(Buffer.from(pinned.release, "utf8"));
  if (actual !== pinned.hash) {
    fail(
      `${file} was changed by hand: its content has sha256 ${actual}, the header says ${pinned.hash} ` +
        `(${REPO} ${pinned.tag}). Restore it with: pnpm sync:vault-abi ${pinned.tag}`,
    );
  }
  console.log(`vault-abi.ts is ${REPO} ${pinned.tag} (${pinned.commit}), sha256 ${pinned.hash}`);
}

/** The release's files, from `gh release download` or, without gh, over HTTPS. */
async function download(tag) {
  const dir = mkdtempSync(join(tmpdir(), "diversify-vault-abi-"));
  try {
    execFileSync("gh", ["release", "download", tag, "-R", REPO, "-D", dir, ...ASSETS.flatMap((a) => ["-p", a])], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    return Object.fromEntries(ASSETS.map((name) => [name, readFileSync(join(dir, name))]));
  } catch {
    const files = {};
    for (const name of ASSETS) {
      const url = `https://github.com/${REPO}/releases/download/${tag}/${name}`;
      const response = await fetch(url).catch((error) => {
        throw new Error(`cannot download ${url}: ${error.message}`);
      });
      if (!response.ok) throw new Error(`cannot download ${url}: HTTP ${response.status} (is ${tag} a release of ${REPO}?)`);
      files[name] = Buffer.from(await response.arrayBuffer());
    }
    return files;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function sync(tag, from, out) {
  const version = TAG.exec(tag)?.[1];
  if (!version) fail(`expected a release tag like v0.1.0, got "${tag}"`);

  let files;
  try {
    files = from
      ? Object.fromEntries(ASSETS.map((name) => [name, readFileSync(join(from, name))]))
      : await download(tag);
  } catch (error) {
    fail(error.message);
  }

  let manifest;
  try {
    manifest = JSON.parse(files["manifest.json"].toString("utf8"));
  } catch (error) {
    fail(`manifest.json of ${tag} is not JSON: ${error.message}`);
  }
  if (manifest.name !== "diversify-vaults") fail(`manifest.json names "${manifest.name}", not diversify-vaults`);
  if (manifest.version !== version) fail(`manifest.json says version ${manifest.version}, the tag is ${tag}`);
  if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? "")) fail(`manifest.json of ${tag} has no commit (not a release build)`);
  const expected = manifest.files?.["vault-abi.ts"];
  const actual = sha256(files["vault-abi.ts"]);
  if (actual !== expected) {
    fail(`vault-abi.ts of ${tag} has sha256 ${actual}, manifest.json says ${expected}; ${out} was not changed`);
  }

  // Write next to the target and rename, so an interrupted run never leaves half a file.
  const temporary = `${out}.tmp`;
  writeFileSync(temporary, headerFor(tag, manifest.commit, actual) + files["vault-abi.ts"].toString("utf8"));
  renameSync(temporary, out);
  console.log(`pinned vault-abi.ts to ${REPO} ${tag} (${manifest.commit}), sha256 ${actual}`);
}

const args = process.argv.slice(2);
const from = option(args, "--from");
const out = option(args, "--out") ?? DEFAULT_TARGET;
const file = option(args, "--file") ?? DEFAULT_TARGET;
if (args.length === 1 && args[0] === "--check") check(file);
else if (args.length === 1 && !args[0].startsWith("--")) await sync(args[0], from, out);
else fail("usage: node scripts/sync-vault-abi.mjs <tag> | --check");
