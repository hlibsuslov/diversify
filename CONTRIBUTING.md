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
pnpm --filter @diversify/web test
pnpm --filter @diversify/web build
pnpm --filter @diversify/web test:e2e   # for changes to the panel; needs Chromium once (see below)
```

- One concern per PR. Describe what changes for the user and how you verified it.
- The PR's title becomes the commit on `main`: `feat(web): search deposit addresses` ([the rules](docs/RELEASING.md#between-releases), CI checks them).
- Any change to how money moves (planner, scheduler, executor, chain drivers, transfers) needs a test in `apps/server/test/` that fails without your change.
- No new dependency without a reason in the PR description.
- UI text lives in `apps/web/src/lib/i18n/` — add every string to all languages (Ukrainian is typed against English, so a missing key fails the build).

- A route, an MCP tool, a table or a settings key that changes fails `test/contracts`. When the change is meant, run `pnpm contracts:update`
  and commit the difference with it.
- `apps/server/test/code-rules` fails on a new function of complexity over 25 or longer than 120 lines (a panel component 250), and on an
  import from a lower layer into a higher one. Split the function; the list of exceptions only gets shorter.
- A refactoring shows that nothing changed: `pnpm behavior origin/main HEAD` (docs/design/refactoring.md).

## Testing the web panel

Three layers, all in `apps/web`. CI runs every one of them.

| Layer | What it catches | Run |
|---|---|---|
| Mock contract (vitest, no browser) | the dev mock answering something the real API would not | `pnpm --filter @diversify/web test` |
| End to end on the dev mock (Playwright, projects `mock` and `mobile`) | broken screens and flows, in English and Ukrainian, on desktop and on a phone | `pnpm --filter @diversify/web test:e2e --project=mock --project=mobile` |
| End to end on a real server (Playwright, project `real`) | the panel and the real API not working together: wallet sign-in, vault, deposits, emergency stop | `pnpm --filter @diversify/web test:e2e --project=real` |

Install Chromium for Playwright once: `pnpm --filter @diversify/web exec playwright install chromium` (on Linux add
`--with-deps`). `pnpm --filter @diversify/web test:e2e` runs all three projects; add `--headed` to watch, or `--ui` to
pick tests and step through them.

The `real` project builds the panel once, then every Playwright worker starts its own server: a temporary data
directory, loopback, a free port, the simulator chain only, paper mode, and neither `.env` nor any `DIVERSIFY_` or
`ACCRUE_` variable from your shell. The test wallet signs in for real, with anvil's public test keys
(`e2e/real/wallets.ts`).

### Adding a scenario

- A mock route the mock contract does not know fails the test: add the route and the server's response schema to
  `test/api-contract.ts`. When the mock disagrees with a schema, fix the mock, never the schema.
- A new flow goes in `e2e/mock/` (or `e2e/real/` when it needs the real API), one independent `test` per scenario.
  Import `test` and `expect` from `e2e/support/fixtures.ts`: any error in the browser console fails the test, unless
  the test expects it with `consoleGuard.allow(/pattern/)`.
- Find elements the way a person does: `getByRole` with the accessible name, then `getByLabel`, then `getByText`. Take
  interface texts from the translations with `t()` from `e2e/support/i18n.ts`, never a copied string. A control without an
  accessible name gets an `aria-label`; `data-testid` only where nothing else can name an element.
- Wait for a state (`expect(...).toBeVisible()`, `expect.poll`), never for a time.
- The dev mock starts over on every page load: navigate with the panel's links, not `page.goto`, when a test needs
  what it made before. `?mock=` flags pick a starting state (see `src/dev/mock.ts`).

### When a test fails

The list reporter prints the error and the step. Failed tests keep a trace and a screenshot in `test-results/`, and
the HTML report goes to `playwright-report/`:

```sh
pnpm --filter @diversify/web exec playwright show-report
pnpm --filter @diversify/web exec playwright show-trace test-results/<test>/trace.zip
```

The trace replays the test step by step: the page at each action, the console, the network. In CI, a failed `e2e` job
uploads `playwright-report` as an artifact; download it and run `show-report` on its folder.

## CI and releases

CI (`.github/workflows/ci.yml`) runs on every pull request and every push to `main`. A tag `vX.Y.Z` on `main` runs
`.github/workflows/release.yml`, which first runs the same CI jobs. How to cut a release: [docs/RELEASING.md](docs/RELEASING.md).

```mermaid
flowchart LR
    pr([Pull request or push to main])
    subgraph ci["CI: ci.yml"]
        app["app: Biome, typecheck,<br>server and MCP tests with coverage,<br>web mock contract, web build"]
        e2e["e2e: Playwright on the dev mock,<br>a phone viewport and a real server"]
        docker["docker: build the image"]
        app --> e2e
    end
    pr --> app
    pr --> docker
    ci --> merge([Merge to main])
    merge --> tag([Tag vX.Y.Z on main])
    subgraph rel["Release: release.yml"]
        rci["ci: the CI jobs again"]
        ver["version: tag, every package.json<br>and CHANGELOG agree; tag on main"]
        img["image: linux/amd64 and arm64,<br>pushed to ghcr.io"]
        sign["cosign: sign the digest"]
        sbom["SBOM (SPDX), attested to the image"]
        gh["GitHub Release: notes,<br>image digest, SBOM"]
        rci --> img
        ver --> img
        img --> sign --> sbom --> gh
    end
    tag --> rci
    tag --> ver
```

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
