# `diversify`: one command for the terminal, scripts and agents

Status: 2026-12-24. PR 1 to 5 of 6 are built. This document holds the decisions; the owner's task text is not in the repository.

## What it is

The engine's MCP tools as shell commands. An owner looks at the state and stops buying; a script gets JSON and an exit code; an agent
with a shell gets short answers without loading every tool's description. It complements MCP: Claude Desktop, the web and phones have
no shell.

It is not a second implementation. Commands come from the same `createTools()` as the MCP server, so a new tool is a command at once; what
only the owner may do is a second list (`apps/mcp/src/cli/owner-commands.ts`), which the MCP server never sees. `check`, `export-setup` and
`plan` are commands of the CLI built the same way, out of requests the tools make too. All of them, with their options: [CLI.md](../CLI.md),
made from the registry.
It talks only to the HTTP API: no database, no wallet keys. Maintenance of the data file stays in `pnpm cli` (backup, reset-owner,
reconcile, offline kill).

## Principles

1. One registry. The CLI owns only reading the line, printing, short names and keeping the key.
2. Two layers of names. Full names (`get-strategy-readiness`) equal the MCP names and are stable; short ones (`send`, `buys`; `apps/mcp/src/cli/short.ts`) are for
   people, work in the interactive mode and in the shell, and may change: a script uses the full ones. No short name is a full name of something else.
3. `--json` equals `structuredContent` and is a contract: a field removed or changed is noted in `UPGRADING.md`. Text may change freely.
4. **The boundary is who is signed in, on the server.** Consent in the CLI prevents accidents. It does not stop an agent with a shell,
   which can call the API with the same key or sign-in.
5. Stopping is always easier than starting: `emergency-stop` and switching a strategy off never ask.
6. No new runtime dependency.
7. Behaviour follows [clig.dev](https://clig.dev/); deviations are listed below.

## Signing in

| How | Rights | Kept |
|---|---|---|
| `login`, in the panel | everything the owner can do | an owner session of 12 hours, a row of its own in Settings > Account |
| `connect` | what the owner approved for the key, never more | the key |
| `login --key`, or `DIVERSIFY_API_KEY` | what the key's scope allows, never more | the key |

`diversify mcp serve --profile <name>` works with a key saved this way, and only a key: a profile that holds the owner's sign-in is refused, and
without a profile the last sign-in is never used instead ([connect.md](connect.md)).

- In the panel: the terminal shows a code and a link; the owner, signed in there, compares the code and confirms with the master password
  (`apps/server/src/api/device-login.ts`, in the manner of RFC 8628). The terminal never sees the password or a wallet's signature.
- `connect` is the same exchange for an API key: the owner chooses its access and limits in the approval, and only a `full` key takes the password. The
  request is kept in `pending.json` beside the credentials (0600), so a command that was stopped goes on with the same code. Without a terminal it waits
  50 seconds and ends with 75 (not approved yet). `agent setup <client>` adds the MCP entry and the skill ([agent-access.md](agent-access.md)).
- **An API key of any scope still can't turn on live trading, move money between chains, or do anything else that is the owner's.** The server
  decides that, not the CLI; the CLI only leaves such commands out of the menu.
- An open vault is not a sign-in. It means nobody is asked for the master password; who may ask the engine for anything is still checked,
  otherwise whoever reaches the port could withdraw. A locked vault is offered to be opened right after signing in.
- Kept in `~/.config/diversify/credentials.json` (`DIVERSIFY_CONFIG_DIR` moves it), file 0600, folder 0700; a file others can read is refused.
  One entry per engine; signing in again ends the former session on the server. `logout` ends it and forgets it.
- `DIVERSIFY_API_KEY` wins over a sign-in, and an empty one is an error: a script whose secret is missing must not become the owner.
- **Profiles**: `login --profile <name>` saves a sign-in under a name, beside the one each engine has; `--profile <name>`, anywhere on the line,
  or `DIVERSIFY_PROFILE` uses it, and the option wins. For several engines, and for several agents with a key of their own on one engine, whose
  limits and log entries are then told apart. `diversify profiles` lists name, engine and kind. A profile holds its engine's address: nothing
  saved under the name, or `DIVERSIFY_URL` naming another engine, is an error (4), never the owner's sign-in instead; a profile beside
  `DIVERSIFY_API_KEY` is refused. A profile is a convenience, not a wall: programs of one Unix user can all read the file. An agent that must
  not use the owner's sign-in runs as another user, or gets only a key and a `DIVERSIFY_CONFIG_DIR` of its own.
- Passwords, keys and phrases are typed hidden, or come from `-` or `@file`. On the command line they are refused: other programs can read it.
- `/api/auth/device/start` is open to anyone who reaches the engine and has a limit per address, as the sign-in challenge does. Behind a
  tunnel all addresses look the same, so a stranger could use the limit up and delay a sign-in ([tunnels.md](tunnels.md)).

## Interactive

`diversify` without a command, in a terminal, stays open (`apps/mcp/src/cli/ui/`) and takes the whole window (owner's decision 2026-12-29): what
was said above, the prompt at the bottom. Leaving gives the shell back as it was.

- The transcript is the program's own (5,000 lines): PgUp, PgDn and the wheel go through it, typing returns to the newest. The wheel needs the
  mouse, so text is selected with Shift held. `/clear` empties it.
- `diversify watch` stays inline: it is called for one thing, and what ended belongs in the shell's scrollback.

- `/` opens the menu of what this sign-in may do; `@` names a strategy, basket or wallet; Tab completes options and their values.
- The rest of a line is offered in grey while it is typed: of the marked name, or of what ran before. Tab, → or End takes it, Alt+→ a word of
  it. **Enter never takes what is grey**: on a name not typed in full it first puts the name on the line, and only the next Enter runs it. A
  number is never completed by Enter (3 is not the beginning of 30), a name typed in full is the one meant even where a longer one begins
  with it, and with nothing typed nothing is marked and Enter chooses nothing until ↓ is used. Options typed among the words of a name are never replaced with it.
- Grey repeats only lines that were read as a command: one that was refused may be a password typed after a slip. A line with `--yes`, or with
  the words that stand for it (`--confirm-phrase`), is not repeated either. Tab takes what is in grey, never something else.
- An empty line offers what usually comes next: `/unlock` for a locked vault, `/on` after a new strategy, the corrected command word after a slip.
  Nothing that spends or sends is offered.
- What has an order or a size is set with ← → instead of typed (`ui/scales.ts`, `ui/dials.ts`): levels (a key's scope, the fee level, risk),
  percents, dollar limits. Any other number can still be typed, and the schema has the last word. A new key starts at the least rights. An
  amount to send or swap offers parts of what is free on the wallet, not of what strategies own there (ADR 0006), says how much that is, and
  starts empty: no sum is chosen for a person.
- A basket's weights are one screen: ↑ ↓ the token, ← → its weight, `e` makes all equal, `f` gives the marked one what is left. They are taken
  only at 100%.
- Every screen is tested from 20 to 200 columns and from 10 to 50 rows. Under 16 rows the keys take one line, so that the question fits.
- What a command needs is asked for, one thing at a time, from the schema: names instead of ids, percent instead of basis points, amounts in
  whole units. A command whose `id` can't be picked from a list fails a test.
- Every change is shown in words before it is made, wallets by name; `d` shows the request itself (`api`, which has no words, always shows it). Money, and what can't be undone, starts at "No", and what was typed before
  the question appeared does not answer it. A question longer than the window scrolls: the trading mode stays in sight, and a yes counts only
  once the end was shown. Live trading takes the engine's phrase.
- A part of a rule is changed from what it is now: an object sent in part would set the rest of it back to the defaults.
- Not asked for, only typed as JSON: a basket item's `alternatives` and other optional parts of a list's items.
- `/watch` is the live screen (below). A command that starts a buy or a send opens it by itself; what is over stays in the transcript.
- Lists people look at most (buys, strategies, wallets, deposits, baskets) are tables; a narrow window loses columns, never the end of a number.
- Shift+Tab is plan mode: changes are worked out and shown, nothing is sent.
- Deposits, buys and problems appear as they happen (`/news` turns that off).
- A secret has the window for itself and leaves nothing in the transcript or the scrollback. The history file keeps only lines that were accepted.
- No dependency was added: Node's `readline` reads the keys.

### The first screen

The mascot beside the name, the money in one line, the most urgent thing that waits: five rows of the 24 a laptop's terminal opens with
(owner's decision 2026-12-24). It is redrawn together with the prompt, so it is gone with the first command and leaves
nothing in the transcript; `/clear` brings it back. Mode, vault, rights and address are under the prompt, always. Where the prompt or the menu
needs the rows, the greeting makes room.

### The mascot

The character, shared with the panel and the documents: [mascot.md](mascot.md). Here it is a component of its own: `mascot(theme, act)` gives four lines of ten columns for any screen, marks included; `beside` puts words next to it,
`director()` keeps what it does and since when. It has no name.

- **Look** (`packages/shared/src/mascot/body.ts`). The brand's drawing redrawn for quarter blocks, 20×8 pixels, `#68C9F5` with a lighter crown and darker tentacles.
  A cell shows two colours at most, so the eyes lie across the border of two rows: that leaves a row of its own for mouth and cheeks. A test
  keeps every picture to two colours a cell and to block characters every terminal font has.
- **Moods** (`clips.ts`). A mood is a pose and tracks, one for each part, by the ms since it began. The crown and the tentacles follow a lean
  a moment late, a push has a crouch before and after it, blinks come unevenly. The picture is a function of mood and time, nothing is random.
- **From one mood to another** (`act.ts`): 160 ms by way of what lies between, behind closed eyes. A step of a buy may last 50 ms, so a gesture is
  held for 480 ms, then comes whatever goes on by then; the words beside it are never late. An end is shown at once.

| When | Mood | What it does |
|---|---|---|
| **How things stand: one picture** | | |
| At the prompt; its menu is open | `rest`, `menu` | looks at you; looks down at the menu |
| A secret is typed | `shy` | hides its eyes |
| Vault locked | `sleep` | sleeps, its light turned down |
| Buying stopped | `alarm` | pale, eyes wide, arms up, `!` |
| Not signed in; no answer | `guest`, `away` | tilts its head, `?`; pale, one eye narrowed |
| A buy only waits | `wait` | sits and looks up, `…` |
| **Something goes on: moves** | | |
| Connecting; reading the answer | `connect`, `read` | swims; reads line by line |
| A sign-in is waited for | `login` | looks at the code and at you, waves now and then |
| Price, quote, signature, sending, network | `look`, `check`, `sign`, `send`, `confirm` | looks around; holds a glass to one eye; writes; throws it up and looks after it; taps its tentacles |
| **Something happened: once, then still** | | |
| Signed in; what waited goes on | `hello`, `resume` | hops and waves; gets up, relieved |
| One thing bought or sent; a whole basket | `glad`, `happy` | nods; dances |
| A part failed; all of it | `partial`, `sad` | shows `✓`, then sees `✗`, no dance; turns pale and sinks |

It is not shown at a question about money: nothing there may distract or urge. Every mood differs from every other by shape alone, so it works
without colours (`NO_COLOR`), in 16 or 256, and on a light background, behind which it paints no box. It leaves first where a window is small:
the buys matter more.

### What moves

Owner's decision 2026-12-24: **something moves only while something happens**. A step of a buy under way, a request being answered, a sign-in
being waited for: a spinner and a light over the words. The mascot follows the same rule, and may react to an event once. The prompt, a locked
vault, an empty live screen and a buy that only waits (the US market, the vault, fees) stand still; a test holds the prompt to it. `DIVERSIFY_REDUCED_MOTION=1` stops the rest, `NO_COLOR` takes the colours.

## Watching

`diversify watch [strategy|id]` follows the engine step by step: quote, check, sign, send, confirm for every transaction, and why it waits.
In a terminal it is the live screen; in a pipe, a line per step; with `--jsonl`, one JSON object per change (`LiveItem` in
`apps/mcp/src/cli/live.ts`), the last one `{"type":"end","ending":…}`.

- How things are comes from `GET /api/activity/feed` and `/api/activity/trace/:id`; the event stream (`/api/stream`) only shows a step at once
  and says when to look again. A lost event costs seconds, never the truth. A reading that began before an event does not take a step back.
- News is what was not over at the first reading, not what is newer by the clock: the computer's clock and the engine's may differ.
- `--until-done` ends when nothing followed is under way: 0 all done, 1 something was not, 75 still going at `--timeout` (10 min by default).
- `--wait` on a command that starts a buy or a send does the same for what it started and adds `outcome` to the answer. The command is sent
  once; if only the watching fails, its answer is still printed, `outcome.ending` is `unknown` and the code is 5: watch on, do not repeat it.
  Operations that went on before the command are not its own: they are set aside when the owner has agreed. A deposit is followed by the
  batches bought with it, a retry by its own buy. Ctrl+C ends the waiting; the answer is still printed (`outcome.ending` `stopped`, 130).
- Watching only reads, and leaving it stops nothing.

## A setup as a file

`export-setup [--file f]` writes baskets and strategies as JSON, `plan <file|->` says what the file would change, `apply <file|->` changes exactly
that. The schema and the comparison (`packages/shared/src/setup.ts`, pure) are shared; reading and printing is `apps/mcp/src/cli/setup-commands.ts`, the steps
`apps/mcp/src/cli/apply.ts`.

- **The file** begins with `"diversifySetup": 1`, its version. Baskets and strategies go by name, tokens by chain and address; `symbol` is a remark
  nobody trusts, `notes` are the owner's own lines. No ids, wallets, balances or secrets. An unknown field is refused with its path. A field left
  out of something that exists is left as it is; of something new it takes the engine's
  default. The plan shows what the file says and the pricing policy the owner's setting gives; the other defaults are seen with the next export.
- **Names have to be clear.** Two baskets or two strategies of one name, in the file or in the engine, are refused with their ids. There is no
  renaming: a new name is a new basket, and the plan says so.
- **Nothing is deleted.** What the file does not name is listed as left alone.
- **Steps**: switching off first, then baskets, then strategies, then switching on. A new strategy is always created switched off; `"enabled": true` is a
  step of its own at the end, so it never buys half a setup.
- **Consent** is that of the single commands, each step's shown in the plan. `--yes` covers the plan; a person at a terminal is asked for it, and
  once more before a strategy goes on. Every request goes through the same tool as the single command, with the rights the key has.
- **Somebody else's change is not overwritten.** `--plan-hash` accepts only the plan that was looked at. Before each step the engine is read again and
  compared with what the plan saw; a difference stops it (`plan_changed`). The API has no compare-and-set, so the milliseconds between that
  reading and the request remain.
- **It stops at the first failure** and names each step `done`, `failed`, `unknown` (the answer was lost) or `not_started`. The rest is planned anew by
  the next run, which finds what is done by its name: a repeated apply makes nothing twice. At the end the engine is compared with the file again.
- **What a strategy does not say in the file**: its wallet, and moves between its chains (the owner's switch). Addresses to send bought tokens to are
  accepted only as the API accepts them, from the address book.

Exit codes of `plan`: 0 no change, 1 changes, 2 the file is wrong. A failure to read the engine keeps its own code (4, 75) and prints nothing on stdout.

## Check

`diversify check` (`apps/mcp/src/cli/check.ts`) is one look, for cron and agents: is anything wrong that somebody has to do something about? 0 all well, 1
something is, 4 or 75 it could not look. A line each with what to do; with `--json`, `attention[].code` is fixed:
`emergency_stop`, `vault_missing`, `vault_locked`, `chain_down`, `books_disagree`, `stuck`, `engine_hangs`, `buys_fail`, `needs_approval`,
`waits_for_money`, `waits_for_fees`, `no_gas`. `--ignore vault_locked` leaves out a state that is meant to be. What waits as it should (the market is
closed, the pot is still small) is listed under `waiting` and is not a reason for 1; what could not be read is under `unchecked`.

## Lists

`--csv` and `--ids` work for commands that answer with a list (`apps/mcp/src/cli/rows.ts` says which field; a test keeps every `list-…` command in it). Others
refuse them before the engine is called.

- `--csv` is RFC 4180 with a header row; a field inside a field is a column (`state.potUsd`), a list in a cell is JSON, `--pick` chooses the columns.
  Names are other people's text: what a spreadsheet would run (`=`, `+`, `-`, `@` at the beginning) gets an apostrophe in front; a number stays one.
- `--ids` prints one id a line. Tokens have none: a token is a chain and an address.
- When there are more rows than the answer holds, stderr says how many.

## For AI agents

An agent with a shell can do with the CLI what it can with the MCP server: the commands are the same tools. What it needs to know comes with it:

- `diversify guide` (`apps/mcp/src/cli/agent-guide.ts`): how to call it, find and follow a token, compose a basket, set a strategy up, see a buy
  through, and the same rules as the MCP server's. A test runs every line of it through the real schemas. `--full` adds the concepts,
  `--skill` the header of a skill file: `diversify guide --skill > ~/.claude/skills/diversify/SKILL.md`.
- Several changes at once go through a setup file: export, edit, `plan`, the owner's yes, `apply --plan-hash`.
- `diversify commands <words> --json` is a short list (name, scope, consent, options); `diversify help <command> --json` has one command's schemas.
- `--pick strategies.id,strategies.name` keeps the fields that are needed. A field that is not there is an error naming those that are.

## Consent

`apps/mcp/src/cli/consent.ts`, a table by tool and arguments. A test fails for a writing tool that is not in it; a write unknown to
the table asks.

| Level | Examples | In a terminal | Without one |
|---|---|---|---|
| `none` | reads, dry runs, stopping, creating a strategy (it starts switched off) | runs | runs |
| `confirm` | editing a basket, strategy or settings; switching on; deleting; closing | shows was -> will be, takes `yes` | needs `--yes`, else 3 |
| `spend` | run now, fund, retry or release a buy, send, convert, withdraw, trade | the same, and says whether the money is real | needs `--yes`, else 3 |
| phrase | live trading, closing a strategy, repairing the books | the phrase, typed | the phrase as an option; `--yes` is not enough, else 3 |

- `--yes` stands for the tool's own `confirm: true`: one consent, not two. `close-strategy` asks for its phrase instead.
- `--dry-run` runs the tool against a client that reads and never writes: the first write is shown, not sent. The request is the one
  that would go out, because the tool itself built it. `replan-strategy` has a dry run of its own, which the server carries out.
- A command that shows a secret needs `--out FILE` or a terminal; the file is opened before the secret is made and is readable only by its owner.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | done |
| 1 | refused or failed; `plan`: there are changes; `check`: something needs attention |
| 2 | wrong call: command, option, value |
| 3 | the owner's consent is missing |
| 4 | the key is missing, rejected or too narrow |
| 5 | `--wait`: accepted, but still going at `--timeout`, or its end could not be seen. The same call again would do it twice |
| 75 | temporary: engine unreachable, rate limit, vault locked; `watch --until-done`: still going at the timeout |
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

**A name in the place of an id** (`apps/mcp/src/cli/resolve.ts`). A field that holds the id of something a person named (a strategy, a basket, a
wallet, a key) takes the name. Only the whole name counts, in any case; two of one name are refused with their ids; a part of a name is an
error that says which are close. Money does not go by a guess. The question before a change says the name again. An id as the engine makes
them is not looked up, so scripts make no extra request.

**A word without an option** is the name of what the command is about (`run Weekly mix`), or, for a command that only reads, one of the words a
single option of it lists (`history 90d`). Anything else is refused as before, without being repeated.

`--strategy` stands for `--strategy-id`, and `--slippage 1.5`, in percent, for `--slippage-bps 150`. Finer than 0.01% is refused, not rounded. Who
types `--slippage-bps` keeps basis points: Tab does not change the unit.

## Tab in the shell

`diversify completion bash|zsh|fish` prints the script. It asks the hidden `diversify __complete`, so it never falls behind the commands.
Commands, options and listed words come without the engine; names are read from it with a limit of 1.5 s in all, and an engine that is away or
slow gives none and leaves the line alone. Secrets are never offered, only files for them.

A name is somebody's text on a command line: it is written as the shell's own quoting asks, so that `$(...)` in it stays text, and one that
begins with `-`, or looks like an id, goes in as its id, so that a strategy called `--yes` is not a consent. Of a name in several words the
rest is offered only where none of it could be read so: after `run Weekly` the end of "Weekly --yes" is not.

## Deviations

- The prototype patch named in the task did not reach the repository; PR 1 is written from its description and covers the eight defects
  found in it (`apps/mcp/test/cli.test.ts` has a test for each).
- clig.dev suggests prompting for missing input. A single command only asks for consent and passwords, because scripts and agents are half of
  its users; the interactive mode asks for everything.

## Plan

| PR | Content | State |
|---|---|---|
| 1 | commands from the registry, consent, exit codes, `--dry-run`, `commands --json` | built |
| 2 | `login`, `logout`, `status`, the credentials file, the owner's commands, `api`, the interactive mode. Security review done | built |
| 3 | `watch` (`--jsonl`, `--until-done`), `--wait`, `--timeout`, `--pick`, tables, `guide` with a skill for agents | built |
| 3b | `--csv`, `--ids`; profiles | built |
| 4 | short commands outside the interactive mode, lookup by name, completion | built |
| 5 | a setup as a file (`export-setup`, `plan`, `apply`), `check` for cron, `docs/CLI.md` from the registry | built |
| 6 | one-file build in the release, a wrapper in the Docker image, help grouped by subject | |

`npx @diversify/...` must never appear in the docs: that npm scope belongs to another project, so it would install a stranger's program.

## Owner's decisions (defaults until answered)

| # | Question | Default |
|---|---|---|
| 1 | May the CLI spend money? | **Answered 2026-12-23: yes, everything the owner may do, once signed in** |
| 2 | Publish to npm? | No: GitHub Release and Docker |
| 3 | Which key for the CLI? | `read`; `control` to stop buying from the terminal |
| 4 | Keep the key or the sign-in in a `0600` file? | Yes; a system keychain later |
