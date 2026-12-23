# `diversify`: one command for the terminal, scripts and agents

Status: 2026-12-23. PR 1 of 6 is built. This document holds the decisions; the owner's task text is not in the repository.

## What it is

The engine's MCP tools as shell commands. An owner looks at the state and stops buying; a script gets JSON and an exit code; an agent
with a shell gets short answers without loading every tool's description. It complements MCP: Claude Desktop, the web and phones have
no shell.

It is not a second implementation. Commands come from the same `createTools()` as the MCP server, so a new tool is a command at once.
It talks only to the HTTP API: no database, no wallet keys. Maintenance of the data file stays in `pnpm cli` (backup, reset-owner,
reconcile, offline kill).

## Principles

1. One registry. The CLI owns only reading the line, printing, short names and keeping the key.
2. Two layers of names. Full names (`get-strategy-readiness`) equal the MCP names and are stable; short ones (`why`, PR 4) are for people.
3. `--json` equals `structuredContent` and is a contract: a field removed or changed is noted in `UPGRADING.md`. Text may change freely.
4. **The boundary is the key's scope on the server.** Consent in the CLI prevents accidents. It does not stop an agent with a shell,
   which can call the API with the same key.
5. Stopping is always easier than starting: `emergency-stop` and switching a strategy off never ask.
6. No new runtime dependency.
7. Behaviour follows [clig.dev](https://clig.dev/); deviations are listed below.

## Consent

`apps/mcp/src/cli/consent.ts`, a table by tool and arguments. A test fails for a writing tool that is not in it; a write unknown to
the table asks.

| Level | Examples | In a terminal | Without one |
|---|---|---|---|
| `none` | reads, dry runs, stopping, creating a strategy (it starts switched off) | runs | runs |
| `confirm` | editing a basket, strategy or settings; switching on; deleting; closing | shows was -> will be, takes `yes` | needs `--yes`, else 3 |
| `spend` | run now, fund, confirm and execute a run, retry or release a buy, send, convert | refused, 3 | refused, 3 |

- `--yes` stands for the tool's own `confirm: true`: one consent, not two. `close-strategy` asks for its phrase instead.
- `--dry-run` runs the tool against a client that reads and never writes: the first write is shown, not sent. The request is the one
  that would go out, because the tool itself built it. `replan-strategy` has a dry run of its own, which the server carries out.
- `--yes` never opens `spend`.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | done |
| 1 | refused or failed |
| 2 | wrong call: command, option, value |
| 3 | the owner's consent is missing |
| 4 | the key is missing, rejected or too narrow |
| 75 | temporary: engine unreachable, rate limit, vault locked |
| 130 | Ctrl+C |

They follow the error's `kind` and `retryable`, never its text. Two rules matter to scripts:

- An unanswered question about the key's scope is not "a read key": the command goes on and the server decides.
- **A write whose answer was lost is 1, not 75**: it may have gone through, and a script that repeats on 75 would do it twice. When the
  connection was never made (refused, unknown host) nothing was sent, so that is 75. The MCP tools now make the same distinction.
  Only what does no harm twice (`emergency-stop`, switching off, a read) answers 75 after a lost answer: an edit repeated by a script
  could undo what the owner changed in between.

## Reading the line

Options come from the tool's input schema: `--percent-bps` for `percentBps`. Switches take no value and have a `--no-` form. A list of
plain values is comma-separated, repeated, or a JSON array. "Yes, do it" is refused as ambiguous: a text with a comma goes in JSON. Objects are JSON, `@file` or `-` for
stdin. `--args` takes everything as one object; a single option wins over it. Unknown options, and unknown fields inside an object, are refused, with up to three
suggestions; a suggestion is never run. A value typed in the wrong place is not repeated in the error: it may be a secret.

## Deviations

- The prototype patch named in the task did not reach the repository; PR 1 is written from its description and covers the eight defects
  found in it (`apps/mcp/test/cli.test.ts` has a test for each).
- clig.dev suggests prompting for missing input. The CLI only asks for consent: scripts and agents are half of its users.

## Plan

| PR | Content | State |
|---|---|---|
| 1 | commands from the registry, consent, exit codes, `--dry-run`, `commands --json` | built |
| 2 | profiles, `login`, `logout`, key file. **Security review** | |
| 3 | `--jsonl`, `--csv`, `--pick`, `--ids`, tables, `--wait`, `--timeout`, `events --follow` | |
| 4 | short commands, lookup by name, `check` for cron, grouped help | |
| 5 | completion, `docs/CLI.md` from the registry, a skill for agents | |
| 6 | one-file build in the release, a wrapper in the Docker image | |

`npx @diversify/...` must never appear in the docs: that npm scope belongs to another project, so it would install a stranger's program.

## Owner's decisions (defaults until answered)

| # | Question | Default |
|---|---|---|
| 1 | May the CLI spend money? | No: the panel and MCP |
| 2 | Publish to npm? | No: GitHub Release and Docker |
| 3 | Which key for the CLI? | `read`; `control` to stop buying from the terminal |
| 4 | Keep the key in a `0600` file? | Yes; a system keychain later |
