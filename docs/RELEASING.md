# Releasing

A release is a signed git tag `vMAJOR.MINOR.PATCH` on `main`. Pushing the tag does the rest: checks, a signed multi-arch image,
an SBOM and the GitHub Release. Nothing is published from a laptop.

## Between releases

- **One task, one pull request, one commit on `main`.** Pull requests are squashed: the title becomes the commit and the description its text.
  There are no combined branches that gather several tasks before `main`; what has to go out together is one release, not one branch.
- **The title is written for the reader of `main`**: [Conventional Commits](https://www.conventionalcommits.org), then what changes in plain words,
  72 characters at most. `feat(web): search deposit addresses`, `fix: a refused buy returns its money once`, `feat!: remove the former accrue names`
  (`!` marks a breaking change). CI checks it (`scripts/release/pr-title.mjs`).
- **The changelog grows with the work**: a change somebody who runs the engine will notice adds its line under `## [Unreleased]`.

## Versioning

[Semantic Versioning](https://semver.org). One version for the whole repository: the root `package.json`, every
workspace `package.json` (`apps/*`, `packages/*`), the git tag and the changelog entry always agree, and the release
workflow refuses to run when they do not. `/api/health` reports the version of `apps/server/package.json`.

The number says what is inside: something new makes a minor release (`0.4.0`, `0.5.0`), only fixes make a patch release (`0.4.1`). While the
major version is 0, a minor release may break things and a patch release never does.
After 1.0.0 a breaking change needs a major release. These count as breaking:

- an environment variable renamed, removed or given a different meaning (`.env.example`, README table);
- an HTTP API or MCP tool contract change that old clients cannot handle (`packages/shared`, `apps/mcp`);
- a database change that cannot be rolled back by restoring the previous image and a backup (the schema only moves
  forward: `PRAGMA user_version` migrations in `apps/server/src/db/db.ts`);
- a change to how funds move or which guards apply that an owner would not expect from the previous version.

A breaking change is written under **Changed** or **Removed** in the changelog and says what to do.

## One release, one theme

A release has one theme, and it comes out when the theme is finished. The name on GitHub is the number and the theme, `v0.2.0: Direct delivery`,
in a few words a stranger understands. The theme is the first line of the tag's message; a tag without one is called by its number. A pre-release
(`0.5.0-rc.1`) is made only when somebody is going to try it.

## Cut a release

1. **Start from a green `main`.** Everything for the release is merged and CI passes. The release is a pull request of its own that
   changes only the versions and the changelog.
2. **Pick the version** from the changes since the last tag (see above). A pre-release is `0.2.0-rc.1`.
3. **Bump every `package.json`** (root, `apps/*`, `packages/*`) to the same version. From the repository root:

   ```sh
   VERSION=0.2.0
   for f in package.json apps/*/package.json packages/*/package.json; do
     sed -i.bak -E "s/^(  \"version\": )\"[^\"]*\"/\1\"$VERSION\"/" "$f" && rm "$f.bak"
   done
   git diff --stat   # five files, one line each
   ```

4. **Write the changelog.** In `CHANGELOG.md` rename `## [Unreleased]` to `## [VERSION] - YYYY-MM-DD` (today), add an
   empty `## [Unreleased]` above it, and update the two links at the bottom (`[Unreleased]` compares `vVERSION...HEAD`,
   `[VERSION]` points at the compare range from the previous tag). Use the headings Added, Changed, Deprecated,
   Removed, Fixed, Security. This text becomes the release notes, so write it for people who run the engine. Read them as they
   will be published:

   ```sh
   node scripts/release/notes.mjs "$VERSION"
   ```

5. **Run the checks the release will run** (a failure here is cheaper than a failed tag):

   ```sh
   pnpm install --frozen-lockfile
   pnpm -r typecheck
   pnpm --filter @diversify/server test
   pnpm --filter @diversify/mcp test
   pnpm --filter @diversify/web build
   pnpm sync:vault-abi --check   # vault-abi.ts is the diversify-vaults release it names
   docker build -t diversify:release-check .
   ```

   The vault ABI must be pinned to the diversify-vaults release this version is meant to work with. To change it,
   run `pnpm sync:vault-abi <tag>` in its own pull request before the release (releases: [diversify-vaults](https://github.com/hlibsuslov/diversify-vaults/releases)).

6. **Merge** the release pull request (title `chore(release): vVERSION`).
7. **Tag that commit with the theme, sign the tag and push it.**

   ```sh
   git switch main && git pull --ff-only
   git tag -s "v$VERSION" -m "v$VERSION: A new panel"
   git tag -v "v$VERSION"                      # a good signature, the theme on the first line
   node scripts/release/title.mjs "v$VERSION"  # the name the release will have
   git push origin "v$VERSION"
   ```

   `git push` goes to the remote that is GitHub. Signing needs its one-time setup (below).

8. **Watch the run** in the Actions tab (workflow *Release*). When it is green, check the release page and verify the
   image (below).

## What the workflow does

`.github/workflows/release.yml`, triggered by a `v*.*.*` tag:

1. **ci**: the same jobs as every pull request (typecheck, server and MCP tests, web build, Docker build).
2. **version**: the tag is a semantic version, every `package.json` has that version, `CHANGELOG.md` has an entry for it,
   and the tagged commit is on `main`.
3. **image**: builds `linux/amd64` and `linux/arm64`, pushes `ghcr.io/hlibsuslov/diversify` with the tags `X.Y.Z`,
   `X.Y` and (from 1.0.0) `X`, plus `latest` for a stable release. A pre-release only gets its own tag. The build
   records SLSA provenance (`mode=max`). The image digest is signed with cosign keyless: the signing identity is this
   workflow, proven by GitHub's OIDC token, and the signature is in the public Sigstore log. An SBOM (SPDX, made by
   Syft) is attached to the image as a signed attestation.
4. **release**: creates the GitHub Release, named by the first line of the tag's message (`scripts/release/title.mjs`). Its text
   (`scripts/release/notes.mjs`) is the changelog section (of a very long one the introduction and a link) and the image reference with the
   verification commands; GitHub's generated list of pull requests (categories in `.github/release.yml`) and the SBOM as an asset follow.
   A tag with a `-` in it (`0.2.0-rc.1`) is marked as a pre-release.

If a job fails, fix the cause and use *Re-run failed jobs*; finished jobs are not repeated. Re-running the whole
workflow rebuilds the image and moves the version tags to the new digest. A release that is already published keeps its name and its text,
corrected by hand or not: a re-run replaces only the SBOM and the digest named in the text.

A wrong release is not repaired by moving the tag. Publish the next patch version, and mark the faulty GitHub Release as
a pre-release or add a warning to its notes.

## Verify a release

You need a recent [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) (3.x, the version that signs).

```sh
IMAGE=ghcr.io/hlibsuslov/diversify
VERSION=0.1.0

# Signature: made by this repository's release workflow on a version tag.
cosign verify "$IMAGE:$VERSION" \
  --certificate-identity-regexp '^https://github.com/hlibsuslov/diversify/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# SBOM attestation (SPDX); the document is in the `payload` of the printed envelope.
cosign verify-attestation "$IMAGE:$VERSION" --type spdxjson \
  --certificate-identity-regexp '^https://github.com/hlibsuslov/diversify/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# Platforms and the build provenance recorded by BuildKit.
docker buildx imagetools inspect "$IMAGE:$VERSION"
docker buildx imagetools inspect "$IMAGE:$VERSION" --format '{{ json .Provenance }}'
```

For the strictest check pin the digest: run the commands against `$IMAGE@sha256:...` from the release notes.

## First release, one-time setup

- **Package visibility.** A package created by the first workflow run is private. Open the package settings
  (`https://github.com/users/hlibsuslov/packages/container/diversify/settings`), *Change visibility*, *Public*.
  Visibility cannot be changed through the API.
- **Social preview and pinned repository.** Upload `docs/media/social-preview.png` (made by `node apps/web/scripts/social-preview.mjs`) in *Settings > General > Social
  preview* and pin the repository in your profile. Neither has an API.
- **Private vulnerability reporting** must be on (*Settings > Advanced Security*): `SECURITY.md` sends reporters there.
- **Signed tags.** Tell git which key signs, once: with an SSH key `git config --global gpg.format ssh` and
  `git config --global user.signingkey "<the public key>"`. Add the same key on GitHub as a *signing* key (*Settings > SSH and GPG keys*), so the tag
  shows as Verified. For `git tag -v` git also needs `gpg.ssh.allowedSignersFile`, a file with the line `<your email> <the public key>`.
- Optional: a branch rule for `main` that requires the CI checks, and a tag rule for `v*` that blocks deleting and
  moving tags (*Settings > Rules*).

## Dependencies of the pipeline

GitHub Actions are pinned to full commit SHAs with the version in a comment. Dependabot proposes updates monthly;
read the action's release notes before merging, because these actions run with the permission to publish the image.
