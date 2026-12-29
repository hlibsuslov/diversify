// The text of a GitHub Release, printed: the version's section of CHANGELOG.md, then the image. release.yml publishes it; to read it before the
// tag exists: `node scripts/release/notes.mjs 0.4.0` (the digest is known only after the build).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
// GitHub takes at most 125,000 characters, its own list of pull requests included.
const LONGEST = 60_000;

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!version) fail("Usage: node scripts/release/notes.mjs <version>");
const repository = process.env.GITHUB_REPOSITORY || "hlibsuslov/diversify";
const image = process.env.IMAGE || `ghcr.io/${repository.toLowerCase()}`;
const digest = process.env.DIGEST || "sha256:<known after the build>";

process.stdout.write(`${changes(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"))}
## Container image

\`\`\`sh
docker pull ${image}:${version}
\`\`\`

<details>
<summary>Digest, signature and SBOM</summary>

Platforms: linux/amd64, linux/arm64. Digest: \`${digest}\`.

Verify the signature (keyless, made by this repository's release workflow):

\`\`\`sh
cosign verify ${image}@${digest} \\
  --certificate-identity-regexp '^https://github.com/${repository}/\\.github/workflows/release\\.yml@refs/tags/v' \\
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
\`\`\`

The SBOM (SPDX) is attached to this release and to the image as an attestation.

</details>
`);

/** From the version's heading to the next heading or the link list at the end. */
function changes(changelog) {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start < 0) fail(`CHANGELOG.md has no '## [${version}]' entry`);
  let section = lines.slice(start + 1);
  const end = section.findIndex((line) => /^## \[/.test(line) || /^\[[^\]]+\]: /.test(line));
  if (end >= 0) section = section.slice(0, end);
  if (!section.some((line) => line.trim())) fail(`the '## [${version}]' entry of CHANGELOG.md is empty`);
  // Of a longer entry only its introduction (all before the first '### ') and a link to the rest.
  const firstPart = section.findIndex((line) => line.startsWith("### "));
  if (Buffer.byteLength(section.join("\n")) > LONGEST && firstPart >= 5) {
    section = [...section.slice(0, firstPart), "Every change in detail: [CHANGELOG.md](CHANGELOG.md)."];
  }
  // Links to files in the repository must work on the release page too: point them at the tagged tree.
  return `${section.join("\n")}\n`.replace(/\]\(([^):#]+)(#[^)]*)?\)/g, `](https://github.com/${repository}/blob/v${version}/$1$2)`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
