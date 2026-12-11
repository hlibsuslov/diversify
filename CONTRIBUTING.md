# Contributing

Thanks for helping. diversify moves real money, so the bar is "small, tested, explained".

## Getting started

```sh
corepack enable            # pnpm via corepack
pnpm install
pnpm --filter @diversify/web dev:mock   # UI with an in-memory API, no keys needed
pnpm dev                   # server + UI (paper mode, simulator chain)
```

Requirements: Node 24+ (Node 26 recommended: the server runs TypeScript natively) and pnpm. Foundry is needed only for
the optional anvil vault test (below).

## Before you open a PR

```sh
pnpm check                 # formatting and lint (Biome); `pnpm format` rewrites the files
pnpm -r typecheck
pnpm --filter @diversify/server test
pnpm --filter @diversify/mcp test
pnpm --filter @diversify/web build
```

- One concern per PR. Describe what changes for the user and how you verified it.
- Any change to how money moves (planner, scheduler, executor, chain drivers, transfers) needs a test in `apps/server/test/` that fails without your change.
- No new dependency without a reason in the PR description.
- UI text lives in `apps/web/src/lib/i18n/` — add every string to all languages (Ukrainian is typed against English, so a missing key fails the build).

## Vault contracts

The non-custodial vault contracts are in [hlibsuslov/diversify-vaults](https://github.com/hlibsuslov/diversify-vaults); contract changes go there. This repository
pins their ABI: `apps/server/src/chains/evm/vault-abi.ts` is a release asset of diversify-vaults under a header with its
sha256, and a server test fails if the file is edited by hand. To move to a new release: `pnpm sync:vault-abi <tag>`.

The end-to-end vault test runs the server's vault mode against a local anvil and needs a diversify-vaults build:

```sh
git clone --recursive https://github.com/hlibsuslov/diversify-vaults.git ../diversify-vaults
(cd ../diversify-vaults && forge build)
DIVERSIFY_VAULTS_OUT=../diversify-vaults/out pnpm --filter @diversify/server exec vitest run test/evm/vault.anvil.test.ts
```

Without `DIVERSIFY_VAULTS_OUT` (or without anvil) the test is skipped and says why.

## Good first contributions

- Translations (Spanish, Portuguese, Turkish, Vietnamese, …).
- Strategy templates and basket presets.
- A new DEX or chain driver: implement `ChainDriver` in `apps/server/src/chains/` (see `docs/ARCHITECTURE.md`).
- Docs: self-hosting guides for your platform (Umbrel, Start9, Synology, a VPS provider).

## Code style

TypeScript, strict. Node runs `.ts` directly, so: no enums, no namespaces, no constructor parameter properties, relative imports end in `.ts`. Comments explain *why*, not *what*.

Formatting and lint come from [Biome](https://biomejs.dev), configured in `biome.jsonc`; CI runs `pnpm ci:lint` and fails on
unformatted files or lint errors.

- `pnpm format` formats everything; `pnpm lint` lints; `pnpm check` does both without writing.
- Editor: install the Biome extension (VS Code: `biomejs.biome`, recommended in `.vscode/extensions.json`) and make it
  the default formatter with format on save. Other editors: <https://biomejs.dev/guides/editors/first-party-extensions/>.
- A branch started before Biome was added: run `pnpm format` and commit before you rebase, so the rebase does not
  conflict on formatting.
- `git blame` skips the formatting commit when `.git-blame-ignore-revs` is set:
  `git config blame.ignoreRevsFile .git-blame-ignore-revs` (GitHub does this on its own).
- A rule that does not fit a file is turned off in `biome.jsonc` with a comment that says why, not with a suppression
  comment in the code.

## Security issues

Never in public issues — see [SECURITY.md](SECURITY.md).
