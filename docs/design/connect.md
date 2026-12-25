# Connect: reaching the engine from a terminal, an agent or another machine

Status: **steps 1 to 6 are built, 2026-12-24** (step 4 after the owner's yes, as changed by [agent-access.md](agent-access.md)); "Later" waits for the decisions at the
end. What was built otherwise than written, and what was checked, is under [As built](#as-built). It replaces the plan part of [tunnels.md](tunnels.md) for everything but hosted clients and the phone
(see [What happens to tunnels.md](#what-happens-to-tunnelsmd)). The money rules of `AGENTS.md`, the key scopes (ADR 0009) and bounds
(ADR 0020) are not touched by any step.

## The problem as found

The owner's words: the program runs on a local server, access is handed out through tunnels, and adding an MCP client or the CLI
should be simple and governed by keys.

Reading the code and the owner's own setup shows the tunnel is the smaller part. Of seven ways to connect (below), **two** need a
path from outside (a hosted chat client, the panel on a phone). The other five are slow for reasons that have nothing to do with the
network:

1. **The client can't be installed.** `apps/mcp` is `private`, runs from `.ts` sources and needs a checkout, Node 24 and `pnpm install`.
   Every config holds an absolute path (`/path/to/diversify/apps/mcp/src/main.ts`). A Docker install has no Node on the host at all.
2. **A secret is copied by hand.** The key is shown once, pasted into a command (shell history) and kept in the client's own config
   (`~/.claude.json`, `claude_desktop_config.json`) in clear text. The panel's snippet has two placeholders to replace by hand.
3. **The sign-in without copying exists only for the owner.** `diversify login` pairs a terminal by a code confirmed in the panel
   (`api/device-login.ts`), but it gives the owner's session, which the MCP server refuses by design. An agent's key has no such path.
4. **stdio is treated as "same machine only".** So a second machine leads to opening the HTTP port, a reverse proxy or a tunnel.
   stdio over SSH needs none of them: nothing listens, nothing is published.
5. **Two commands, two ports, two rule sets** (`diversify`, `diversify-mcp`; 8787, 8788; env key against saved sign-in).

Evidence from the owner's setup, seen in this session (2026-12-24): a personal Claude plugin starts the MCP server through a launcher at
a fixed path on one server, with the key in that server's credential store. Synced to any other machine it fails (`ENOENT` in the
client's MCP log). Its README says the web chat "needs a remote MCP connector reachable from Anthropic's infrastructure". The
hand-made tunnel behind it was not inspected (no access from here).

## Journeys today

Counted from the README, `apps/mcp/README.md` and the panel. "Steps" are things a person does; installing Node and pnpm counts as one.

| # | Journey | Steps | Secrets copied | Paths or addresses to know | What hurts |
|---|---|---|---|---|---|
| 1 | CLI, same machine | 4: Node + pnpm, `pnpm install`, a shell function, `login` + approve | 0 | 1 path | the function with a path |
| 2 | MCP in Claude Code or Cursor, same machine (stdio) | 7: Node + pnpm, install, make key, copy key, fill 2 placeholders, run, restart client | 1, kept in 2 places | 1 path | key in history and config |
| 2b | Same, engine in Docker (HTTP profile) | 6: edit `.env`, `compose --profile mcp up`, make key, copy, add with a header, restart | 1 | 0 | `.env` edit, a second service |
| 3 | Another machine, same LAN | 9 to 10: rebind or republish the port, allowed host, restart; clone, Node, install on the client; key; config | 1, over plain http | 1 path, 1 address | engine reconfigured, key in clear on the LAN, or an `ssh -L` to keep alive |
| 4 | Another machine, outside the LAN | 3, plus a private network or a tunnel set up by hand | 1 | 1 path, 1 address | undocumented, differs per owner |
| 5 | A coding agent with a shell | as 1, then a key made, copied and put in the agent's environment, and `diversify guide --skill` | 1 (key in env) | 1 path | same as 1 and 2 |
| 6 | Hosted client (claude.ai or ChatGPT in a browser, a cloud agent session) | not possible from the repo | - | - | needs a public address |
| 7 | Panel on a phone | 3 env edits and a private network by hand | 0 | 1 name | passkeys and cookies need https |

## What physically needs a reachable endpoint

A hosted client runs on its vendor's servers and dials **in**. "Claude connects to the server from Anthropic's infrastructure, so make
sure that Claude can reach it from the public internet on port 443" [5]. No client-side trick changes that. The choices are an open
port, a relay somebody runs, or not using a hosted client for this. The same holds for a phone outside the home network, where the
choices are a private network on the phone or a relay.

Everything else (journeys 1 to 5) needs no listening port beyond loopback.

Least-bad answers where an endpoint is unavoidable, before any tunnel:

| Need | Works today without a public endpoint | Cost |
|---|---|---|
| Chat with the engine in Claude | The desktop app, which starts local MCP servers over stdio [5][8]; with step 3 also from another machine | not in the browser or phone app |
| A cloud coding session | "Use a folder on your computer from a cloud session": the session runs commands on the owner's computer through Claude Desktop [7], so `diversify` runs there | the vendor relays and sees it (it reads the tool results anyway); Desktop must stay open |
| Status, stop, strategies on a phone | Telegram: `/status`, `/portfolio`, `/stop`, strategies on and off (`notify/telegram-screens.ts`), outbound only | not the whole panel |

Only what is left after these (the browser and phone chat apps, ChatGPT, the full panel on a phone) needs "Later".

## Options

| Option | For the owner | Who sees plaintext or the secret | Who can act if it is compromised | Depends on, costs | Work | Verdict |
|---|---|---|---|---|---|---|
| **One command from the checkout** (`bin/diversify`: Node, or `docker exec` into the running container) | one `ln -s` | nobody new | - | nothing | small | **build (step 2)** |
| **Key in a profile, not in the client's config** (`diversify mcp serve --profile x`) | none | the key stays in one 0600 file instead of two readable ones | same Unix user, as today | nothing | small | **build (step 1)** |
| **Client config written for you** (`diversify mcp add <client>`) | one command | nobody | - | client formats change [4] | small | **build (step 1)** |
| **stdio over SSH** (`ssh box diversify mcp serve`) | paste one line on the other machine | nobody: SSH end to end | holder of that SSH key, held to one command by `command=` in `authorized_keys` | sshd on the box, which a home server has | small | **build (step 3)** |
| **Pairing for a key** (code shown in the terminal, approved in the panel with scope and bounds) | compare a code, pick a scope | the key crosses loopback (or https) once, is never displayed | a process that can reach the port can ask; only the owner approves | reuses `device-login.ts` | medium | **build (step 4), one yes first** |
| Publish to npm, MCP registry (`npx diversify`) | `npx` | the registry sees downloads | whoever takes the npm account ships code to every agent | an npm account and name | small + release work | later, decision 2 |
| Engine serves its own client (a bundle at `/cli`) | `npm i -g http://box:8787/…` | nobody | integrity only as good as the transport: plain http on a LAN is not | a bundler in the build | medium | later; version always matches the engine |
| `.mcpb` desktop extension for Claude Desktop | double click, key typed into a form | Claude Desktop stores the key | the desktop user | the MCPB tool; Node ships with Desktop on macOS and Windows [8] | medium | later, after npm or the bundle |
| A plugin from this repo (skill + MCP entry) | `/plugin` install | nobody | - | step 2 on that machine | small | later |
| MCP over HTTP inside the engine process (one port) | no second service | - | an MCP parsing bug would sit in the process that holds wallet keys | - | medium | **no**: "holds no keys, no database" is worth a second process |
| TLS on the LAN with an own certificate | trust a CA on every device, or pin it | nobody | - | MCP clients and browsers refuse a private CA by default; passkeys need a real name | large | **no**: SSH covers machines, a private network covers the phone |
| mDNS discovery | none | - | a new multicast announcer; any LAN device can pose as the engine | - | small | **no**: the address is typed once, and step 3 needs none |
| Unix socket or "local means trusted" | none | - | every local process becomes the owner | - | small | **no**: `cli.md` already says an open port is not a sign-in |
| Tor onion service | Tor on every client | nobody | - | hosted clients and wallets can't use it | medium | **no** |
| Engine or MCP process on a VPS | rent and harden a server | the VPS host | whoever owns the VPS: keys (engine) or the key's scope (MCP) | monthly cost | large | **no** as a default: it is custody elsewhere |
| Private network (Tailscale Serve, WireGuard) | an account or keys per device | nobody else [T] | a device on the network, then sign-in still applies | a vendor's coordination, or a VPS | docs + sidecar | later, decision 3: the panel on a phone |
| Public MCP endpoint, TLS ending on the box (Funnel, or frp/`ssh -R` to an own VPS) | start a sidecar, add a connector | the hosted client's vendor (key and all traffic); not the relay [T] | whoever holds that key, within its bounds | Funnel is beta [T] | medium | **built 2026-12-24**: [ADR 0023](../adr/0023-a-public-door-for-hosted-apps.md) |
| Public endpoint through a TLS-ending edge (Cloudflare, ngrok) | account, domain | **the edge**, plus the vendor | the edge operator, within the key | free tiers [T] | medium | later, `read` keys only, as tunnels.md says |
| Vendor's own relay (Anthropic "MCP tunnels") | - | Anthropic | - | "available in Claude Enterprise. On Claude Platform, they're in research preview" [9] | - | not for a personal plan today |
| OAuth 2.1 for hosted clients | sign in on a consent page | - | - | RFC 9728 metadata, a client registry: CIMD preferred, DCR deprecated [3] | large | **built 2026-12-24** for ChatGPT and Claude alone, without a registry (ADR 0023) |

A finding that changes tunnels.md: it assumed hosted clients need OAuth. Claude's custom connectors take a fixed header: "If your MCP
server authenticates with an API key, bearer token, or other fixed credential instead of OAuth, add it … as a request header … Claude
stores each header value securely … and sends it on every request" [5]. MCP over HTTP here already reads `Authorization: Bearer`. So
for Claude the only missing piece is the public path, not an authorization server. ChatGPT, read later the same day: OAuth or its own tunnel, no fixed header (ADR 0023).

Sources, read 2026-12-24 unless a date is given:

- [1] MCP 2026-07-28, transports: <https://modelcontextprotocol.io/specification/2026-07-28/basic/transports> and `…/transports/stdio`,
  `…/transports/streamable-http`. Standard transports are stdio and Streamable HTTP; custom ones "MAY" exist; the stdio framing "works
  unchanged over Unix domain sockets, TCP connections, or any similar channel"; over HTTP "Servers MUST validate the `Origin` header",
  "SHOULD bind only to localhost", "SHOULD implement proper authentication". Read through Context7's copy; the site itself is closed
  to this session.
- [2] Same, base protocol: HTTP transports "SHOULD conform" to the authorization spec, "implementations using STDIO transport SHOULD
  NOT follow this specification, and instead retrieve credentials from the environment". Context7's copy.
- [3] Same, authorization and client registration, changelog: servers "MUST implement OAuth 2.0 Protected Resource Metadata (RFC9728)";
  Client ID Metadata Documents "SHOULD" be supported; Dynamic Client Registration is "deprecated as of protocol version 2026-07-28";
  servers "MUST validate that tokens presented to them were specifically issued for their use". Context7's copy.
- [4] Claude Code, MCP: <https://code.claude.com/docs/en/mcp>. `claude mcp add [options] <name> -- <command> [args...]`, `--scope
  local|project|user`, `--transport http --header`, `${VAR}` in `.mcp.json`, plugin servers, `headersHelper`.
- [5] Claude, custom connectors: <https://claude.com/docs/connectors/custom/remote-mcp>. Quotes above; also desktop extensions
  ("runs the server on your own computer"), up to four request headers, settings can't be changed after adding.
- [6] Claude Code, cloud environments: <https://code.claude.com/docs/en/cloud-environments.md>. Network is "Limited" by default with an
  allowlist; a repo's `.mcp.json` servers load; a network secret is attached by a proxy "to requests for the hosts you list".
- [7] Claude Code in the cloud: <https://code.claude.com/docs/en/claude-code-on-the-web>, "Use a folder on your computer from a cloud
  session": "The session runs in the cloud but reaches your computer through Claude Desktop."
- [8] Desktop extensions: <https://claude.com/docs/connectors/building/mcpb.md>. "Communicates via stdio transport", Node.js "Included
  with Claude Desktop on macOS and Windows".
- [9] MCP tunnels: <https://platform.claude.com/docs/en/agents-and-tools/mcp-tunnels/overview>.
- [T] Tunnel vendors: the table and links in [tunnels.md](tunnels.md), read 2026-12-18, not read again.
- Client config formats (Cursor, VS Code, Codex, Gemini): `apps/mcp/README.md`, read 2026-12-24 through Context7, not read again.

**Not verified** (the network of this session refused the hosts, or nothing here can run it): ChatGPT's connector rules
(`developers.openai.com`); `modelcontextprotocol.io` itself; OpenSSH's `authorized_keys` options `restrict` and `command=` (from
memory of `sshd(8)`); that Claude Desktop starts servers with a short `PATH` (the reason step 1 writes absolute paths); whether a
cloud session's network secret is attached to the MCP client's own requests; Compose's copy of a folder's owner into a new named
volume; `npm install` from a tarball address. Each is marked again where a step relies on it.

## Recommended design

One sentence: **the client becomes one command that finds itself, the key is paired instead of copied and lives in one file on the
machine that runs the client, and a second machine connects by running that command over SSH.** Nothing new listens. Outside access
stays a separate, later, owner-approved thing with a narrower job than tunnels.md gave it.

```
same machine          client ── stdio ──> diversify mcp serve --profile claude-code ── http 127.0.0.1:8787 ──> engine
another machine       client ── stdio ──> ssh box ──> diversify mcp serve --profile laptop ── http 127.0.0.1 ──> engine
engine in Docker      … ──> bin/diversify ──> docker exec -i diversify node apps/mcp/src/cli.ts mcp serve … (inside: 127.0.0.1)
hosted client (later) vendor ── https ──> public path, TLS ends on the box ──> diversify mcp serve --http (keys up to a ceiling)
```

Parts:

1. **`diversify mcp serve`**: the MCP server as a subcommand of the CLI. `diversify-mcp` and `accrue-mcp` stay as they are.
2. **A profile is a credential for MCP too.** `--profile x` (or `DIVERSIFY_PROFILE`) reads the key saved under `x` in
   `credentials.json`. Only a key: a profile that holds the owner's session is refused, as now. `DIVERSIFY_API_KEY` works as before.
3. **`diversify mcp add <client>` / `mcp config <client>`** write or print the client's entry with absolute paths it works out itself
   and no secret in it.
4. **`bin/diversify`**: a launcher in the repo. Node on the host, or `docker exec` into the running container. One `ln -s` puts it on `PATH`.
5. **`--via-ssh user@box`**: the same entry wrapped in `ssh`, with the `authorized_keys` line that holds that SSH key to this one command.
6. **`diversify connect`**: pairing for a key. The terminal shows a code; the owner opens the panel, sees who asks, picks scope and
   bounds, approves; the key goes to the terminal once and into the profile. It is never shown or typed.
7. **The panel's Connect card** shows these commands (no placeholders) and takes the code.

### Journeys after

| # | Journey | Steps | Secrets copied | Paths to know |
|---|---|---|---|---|
| 1 | CLI, same machine | 2: `ln -s` once, `diversify login` + approve | 0 | 0 |
| 2 | MCP client, same machine, Node or Docker | 2: `diversify mcp add claude-code`, approve the code in the panel | 0 | 0 |
| 3 | Another machine in the LAN | 3: on the box `diversify mcp config claude-code --via-ssh me@box` + approve; paste one line on the other machine | 0 | 0; nothing installed there |
| 4 | Another machine outside the LAN | as 3, wherever SSH to the box already reaches (own VPN, a private network) | 0 | 0 |
| 5 | Coding agent with a shell | `diversify connect --profile agent`, approve; the agent runs `diversify --profile agent …` | 0 | 0 |
| 6 | Hosted client | the three answers above; a public path only after decision 1 | 1 (into the vendor's form) | 1 address |
| 7 | Panel on a phone | Telegram now; a private network after decision 3 | 0 | 1 name |

Until step 4 is approved, journeys 2, 3 and 5 take one more step: make a key in the panel and type it once into the hidden prompt of
`diversify login --key --profile <name>`. It still never reaches a client's config or the shell history.

## Threat analysis of what is new

| New thing | Risk | Held by |
|---|---|---|
| MCP reads a key from `credentials.json` | Any program of the same Unix user reads the file | True today for `login --key` and for every client config; this is one 0600 file in a 0700 folder instead of two looser ones. `cli.md`'s advice stands: an agent that must not act as the owner runs as another user, or with its own `DIVERSIFY_CONFIG_DIR`. |
| | A profile holding the owner's session reaches an agent through MCP | `mcp serve` refuses any credential that is not a key, with a test. |
| `mcp add` starts `claude` | Runs a program found on `PATH` | Only on the explicit command; arguments as an array, no shell; the line is printed first. `mcp config` runs nothing. |
| Launcher, Docker mode | Needs the right to run `docker`, which is root on that host | Unchanged fact of Docker; the launcher adds no right. |
| Volume `diversify-cli` in the engine's container | Keys of paired clients lie beside the engine | The engine is the authority on keys already. The volume is apart from `/data`, so a database backup still holds hashes only. |
| stdio over SSH | The other machine's SSH key runs commands as the box user: it could read every profile, the owner's session included | The printed `authorized_keys` line: `command="… mcp serve --profile x",restrict`. That key then speaks MCP with profile `x` and nothing else. Docs call the unrestricted form "for your own laptop only". |
| | A destination like `-oProxyCommand=…` | `--via-ssh` takes `[A-Za-z0-9_.@:-]+` not starting with `-`; `--` before the remote command; every remote word quoted. |
| Pairing for a key (`grant: "key"` on `/api/auth/device/*`) | A stranger who reaches the port asks for a key and talks the owner into approving | Same exposure as `diversify login`, which hands out more (the owner's session). The panel shows name, address, code and the scope asked; nothing approves itself; `full` takes the master password as key creation does; default scope `read`; 10 minutes; 128 pending; 20 starts a minute per address. |
| | A session request approved as a key, or the reverse | The server refuses an approval whose kind differs from the request (`wrong_grant`); the two have different screens. |
| | The key travels in the answer to the poll | Loopback, or https. `connect` refuses plain http to another host. Given once: the pending entry is deleted as it is read. |
| | Keys nobody knows about | Each is a row in Settings with its name, scope, bounds, last use, and an audit event saying it was paired, from where. Revoking works as for any key. |
| No change | Money rules, `OWNER_ONLY`, bounds, live gates, Host allowlist, `DIVERSIFY_TUNNEL`, what listens where | No step edits them. A paired key is an ordinary key made by the owner's approval with the same checks (`confirmGrant`). |

## Implementation

Each step ships alone and ends with `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test`; steps that change a contract say so and
run `pnpm contracts:update`. Function limits of `AGENTS.md` apply (25 complexity, 120 lines).

### Step 1. `diversify mcp serve`, profiles for MCP, config written for the client

No server change. No decision needed.

**Files**

- `apps/mcp/src/serve.ts` (new): the body of `main.ts` as `serveMcp(argv, env, files, say)`. `main.ts` keeps its shebang and calls it.
- `apps/mcp/src/cli/credentials.ts`: new `mcpKey(env, files): { baseUrl; apiKey; profile: string | null; warnings: string[] }`.
- `apps/mcp/src/cli/mcp-command.ts` (new): the `mcp` command. `apps/mcp/src/cli/run.ts`: add `mcp` to `OWN` and `OWN_COMMANDS`, help
  text in `OWN_HELP`. `completion.ts`, `help.ts`: the new words. `cli.ts`: give `CliIo` a `serveMcp` and a `spawn` (injected, so tests stub them).
- `packages/shared/src/mcp-clients.ts` (new, pure) and its export in the package index.

**Contracts**

```
diversify mcp serve [--http [host:port]] [--allow-remote] [--allow-host <name>]…     the server; same flags as diversify-mcp
diversify mcp config <client> [--name <entry>] [--via-ssh <user@host>]                print the entry, run nothing
diversify mcp add <client> [--name <entry>] [--scope local|project|user]              register it (Claude Code), else print
<client>: claude-code | claude-desktop | cursor | vscode | codex | gemini
--profile <name>, anywhere: the key to use; for config and add the default is the client's name
```

```ts
// packages/shared/src/mcp-clients.ts
export const MCP_CLIENTS = ["claude-code", "claude-desktop", "cursor", "vscode", "codex", "gemini"] as const;
export interface McpLaunch { command: string; args: string[] }
export function mcpClientEntry(client: McpClientId, launch: McpLaunch, name?: string): { format: "shell" | "json" | "toml"; text: string; where: string };
export function overSsh(destination: string, remote: McpLaunch): McpLaunch;          // step 3
export function forcedCommand(remote: McpLaunch): string;                            // step 3
```

**Behaviour**

- `mcpKey`: with `DIVERSIFY_API_KEY` set, exactly today's `loadConfig` (a profile beside it is the existing error). Else with a
  profile: `resolveCredentials`; `source: "key"` is used; `"session"` is `ConfigError("Profile <x> is the owner's sign-in. The MCP
  server takes only an API key: diversify connect --profile <x>.", "key")`; `"none"` is `ConfigError("No key is saved under <x> for
  <url>: …", "key")`. Neither set: today's message plus "or save one: diversify login --key --profile <name>". The saved default
  sign-in (no profile) is never used: an MCP client must not become whoever signed in last.
- `serveMcp` over stdio uses `mcpKey`; over HTTP nothing changes (the process holds no key; a profile there is a `ConfigError`).
  The ready line names the profile. stdout stays the protocol's alone: every new message goes to stderr.
- `diversify mcp serve` passes its remaining words to `serveMcp`. The command returns once the server is listening; the process lives
  while stdin is open, as `diversify-mcp` does. `diversify mcp` alone, or `--help`, prints the usage and exits 0.
- The launch line, `launchOf(env)`: `DIVERSIFY_LAUNCHER` when it is an absolute path (step 2 sets it); else `[process.execPath,
  <real path of cli.ts>]`. Then `mcp serve --profile <name>`. Absolute, because a desktop client may start servers with a short `PATH`
  (not verified).
- `mcpClientEntry`: Claude Code is a `claude mcp add [--scope s] <name> -- <command> <args…>` line [4]; Claude Desktop, Cursor and
  Gemini the `mcpServers` JSON block; VS Code the `servers` block with `"type": "stdio"`; Codex the TOML table (formats: the README).
  `where` names the file or says "run in a terminal". No `env` block: there is no key to put in it. A name outside
  `[A-Za-z0-9_-]{1,40}` is refused. Arguments with spaces are quoted for the shell form and plain in JSON.
- `mcp config`: refuses when no key is saved under the profile (exit 4, with the two ways to get one); prints the entry to stdout and
  `where` to stderr.
- `mcp add`: for `claude-code`, when `claude` is on `PATH`, prints the line and runs it (`spawn`, no shell), passing its exit code on;
  not found, or another client: as `mcp config`, and exit 0. It never edits another program's file.
- Existing setups: `diversify-mcp` with `DIVERSIFY_API_KEY` behaves byte for byte as before (`test/bin.test.ts` stays green unchanged,
  except the one added hint in the missing-key message, which its regular expression already allows).

**Tests** (`apps/mcp/test/`)

- `cli-mcp.test.ts`: `mcpKey` for env, key profile, session profile (refused, the token is not in the message), no profile, a profile
  of another engine; `mcp config` for each client against snapshots; names and arguments with spaces and quotes; `mcp add` with a
  stubbed `spawn` (found, not found, non-zero exit).
- `protocol.test.ts`: start `cli.ts mcp serve --profile t` with a temp `DIVERSIFY_CONFIG_DIR` against the live test engine; `tools/list`
  answers; stdout carries only JSON-RPC.
- `packages/shared`: unit tests of `mcpClientEntry` (each client, each format parses: `JSON.parse`, a TOML line check).
- Contracts: the CLI document snapshot changes (`pnpm contracts:update`); say so in the PR.

**Docs**: `apps/mcp/README.md` (Setup: the new way first, the env way kept under "By hand"), `docs/design/cli.md` (Signing in: MCP reads
a key profile), `docs/CLI.md` (generated), `README.md` AI agents section.

**Done when**: from a checkout, `node apps/mcp/src/cli.ts login --key --profile claude-code` then `node apps/mcp/src/cli.ts mcp add
claude-code` gives a working server in Claude Code with no path typed and no key in `~/.claude.json`.

### Step 2. The launcher, and the CLI for a Docker install

No decision needed. Nothing listens; the compose file gains one volume.

**Files**: `bin/diversify` (new, POSIX `sh`, executable), `Dockerfile`, `docker-compose.yml`, `apps/mcp/test/launcher.test.ts` (new).

**Behaviour of `bin/diversify`**

1. Find its own real path through symlinks (`readlink` loop, relative links resolved against the link's folder); `ROOT` is the folder above `bin`.
2. `export DIVERSIFY_LAUNCHER=<that real path>`.
3. Choose how to run. `DIVERSIFY_RUN=node` or `docker` decides; otherwise: **node** when `node` exists, its major version is 24 or
   more and `$ROOT/apps/mcp/node_modules` exists; else **docker** when `docker` exists and the container `${DIVERSIFY_CONTAINER:-diversify}`
   is running (unset: `diversify-on-demand` is tried second); else exit 127 with one message: what was looked for, and the two
   remedies (`pnpm install` with Node 24, or `docker compose up -d`).
4. node: `exec node "$ROOT/apps/mcp/src/cli.ts" "$@"`.
5. docker: `exec docker exec -i [-t] -e DIVERSIFY_LAUNCHER -e DIVERSIFY_PROFILE -e DIVERSIFY_API_KEY -e DIVERSIFY_REDUCED_MOTION -e
   NO_COLOR -e TERM "$container" node apps/mcp/src/cli.ts "$@"`. `-t` only when stdin and stdout are both terminals, so `mcp serve`
   and pipes stay clean. `DIVERSIFY_URL` is **not** passed: inside the container the engine is `127.0.0.1:8787`, a loopback name the
   Host check always lets through, so no `.env` edit.
6. No other logic: no install, no update, no network.

**Docker**

- `Dockerfile`, runtime stage, before `USER node`: `mkdir -p /home/node/.config/diversify && chown -R node:node /home/node/.config &&
  chmod 700 /home/node/.config/diversify`.
- `docker-compose.yml`, service `diversify` (inherited by `diversify-on-demand`): volume
  `diversify-cli:/home/node/.config/diversify`; under `volumes:` `diversify-cli: { name: ${DIVERSIFY_CLI_VOLUME:-diversify-cli} }`.
  The root file system stays read-only. A new named volume takes the folder's owner from the image (not verified here: check with
  `docker compose up` and `diversify login`; if it mounts as root, add `user`-owned init in the image instead, never `chmod 777`).
- Known limits, to state in the docs: a file argument (`plan setup.json`, `@file`) is read inside the container, so pipe it
  (`diversify apply - < setup.json`); with a host port other than 8787 the link that `login` prints has the wrong port (the code still
  works typed into the panel); Windows has no launcher yet (`docker exec` by hand, or Node).

**Tests**: `launcher.test.ts` runs `sh bin/diversify` with a temp `PATH` holding fake `node` and `docker` scripts that print their
arguments: node chosen; node 22 falls to docker; docker without the container gives 127 and both remedies; `DIVERSIFY_RUN` wins; `-t`
absent without a terminal; a symlink in another folder still finds `ROOT`; `DIVERSIFY_URL` is not among the `-e` names. Skipped on
Windows.

**Docs**: `README.md` install (one line after `docker compose up`: `ln -s "$PWD/bin/diversify" ~/.local/bin/diversify`, and the same
for the Node path, replacing the shell function), `apps/mcp/README.md`, `docs/OWNER_SETUP.ru.md`, `docs/SETUP.ru.md`, `UPGRADING.md`
(the new volume; nothing to do).

**Done when**: on a machine with Docker and no Node, `diversify status` and `diversify mcp add claude-code` work after the `ln -s`,
and a sign-in survives `docker compose up -d --build`.

### Step 3. Another machine: stdio over SSH

No decision needed. No code listens; this is two pure functions, one flag and docs.

**Files**: `packages/shared/src/mcp-clients.ts` (`overSsh`, `forcedCommand`), `apps/mcp/src/cli/mcp-command.ts` (`--via-ssh`).

**Behaviour**

- `diversify mcp config <client> --via-ssh <dest>` is run **on the box**. It prints the entry for the other machine:
  `ssh -T -o BatchMode=yes <dest> -- <launcher> mcp serve --profile <name>`, in that client's format, and below it on stderr:
  1. the `authorized_keys` line to put before that machine's public key on the box:
     `command="<launcher> mcp serve --profile <name>",restrict` (options from memory of `sshd(8)`: verify on the target system);
  2. one sentence: without that line the SSH key can run anything as this user.
- `BatchMode=yes`: `ssh` fails at once instead of asking for a password on the channel that carries the protocol.
- `dest` must match `^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$`; anything else is a usage error that does not repeat the value.
- `overSsh` quotes each remote word for a POSIX shell (single quotes, `'\''` inside) unless it is `[A-Za-z0-9_./:=@-]+`.
- `mcp add --via-ssh` is refused: the entry belongs on another machine.
- The CLI from another machine needs no code: `ssh -t box diversify` (document an alias). It uses the sign-ins saved on the box.

**Tests**: unit tests of quoting (spaces, quotes, `$()`, a leading dash), of refused destinations (`-oProxyCommand=x`, `a b`, empty),
snapshots per client; one test that pipes an MCP `initialize` through `sh -c "<printed remote command>"` to prove the printed line
starts the server (no real SSH in CI).

**Docs**: `apps/mcp/README.md` (new section "From another machine", before "Over HTTP"), `README.md` (replace "Reach it from another
machine through an SSH tunnel…" for agents: the panel sentence stays), `docs/AI_AGENTS.ru.md`, `docs/THREAT_MODEL.md` (one paragraph:
the forced command).

**Done when**: Claude Code on a second machine, with nothing of diversify installed, lists the tools through the pasted line, and
`ss -ltn` on the box shows no new listener.

### Step 4. Pairing for a key: `diversify connect` (one yes first, question A)

Changes contracts: say so, run `pnpm contracts:update`.

**Contracts** (`packages/shared/src/api.ts`; all additions, old clients and old servers keep working)

```ts
export const DeviceGrant = z.enum(["session", "key"]);
DeviceLoginStart   = z.strictObject({ name, grant: DeviceGrant.optional(), scope: ApiKeyScope.optional() });   // grant absent = "session"
DeviceLoginRequest = z.object({ name, ip, startedAt, grant: DeviceGrant, scope: ApiKeyScope.optional() });
DeviceLoginApprove = z.strictObject({ userCode, password: …optional(),
  key: z.strictObject({ name: z.string().min(1).max(64), scope: ApiKeyScope, bounds: KeyBoundsInput.optional() }).optional() });
DeviceLoginResult  = …existing variants… | z.object({ status: z.literal("approved_key"), key: z.string(), keyId: Id, name: z.string(), scope: ApiKeyScope });
```

No new route: `/api/auth/device/start|token` stay in `PUBLIC`, `lookup|approve` stay owner-only by the existing pattern, so `OWNER_ONLY`,
the `WRITES` table and the route-sorting test are untouched.

**Server**

- `api/device-login.ts`: `Pending` gains `grant`, `askedScope`, `decided: { name; scope; bounds } | null`. `start(name, ip, grant,
  scope)`, `request()` returns grant and scope, `approve(userCode, by, decided?)`, `take()` returns them. Still in memory only.
- `api/key-issue.ts` (new): `issueKey(app, { name, scope, bounds }, by, how)`: the insert, secret and log lines now inside
  `POST /api/api-keys`, moved without change of behaviour (`pnpm behavior` clean for that route). Both callers use it. The log entry of
  a paired key adds `via: "pairing"`, the client's name and address.
- `api/routes-admin.ts`:
  - `start`: `scope` without `grant: "key"` is 400 `bad_request`. `no_sign_in` and `setup_required` as today, for both grants.
  - `approve`: the body must fit the request's kind: a `key` grant without `body.key`, or a `session` grant with it, is 409
    `wrong_grant` and approves nothing. For a key: bounds are validated as key creation validates them
    (`unknown_strategy`, `bad_expiry`), then `confirmGrant` exactly as `POST /api/api-keys`: the master password for `full` only, and
    `not_initialized` before a vault exists. For a session: unchanged.
  - `token`: an approved key grant checks, as now, that the approver is still an owner (else `expired`), calls `issueKey` in one
    transaction and answers `approved_key`. A bound that expired meanwhile answers `expired` and logs why. An approved session grant is
    unchanged and never carries a key; a test holds both directions.
  - "Sign out everywhere else" drops approved, unread key grants too (`withdrawApprovals` already does).
- Limits as they are: 20 starts a minute per address, 128 pending, 10 minutes, the poll at 60 a minute.

**CLI** (`apps/mcp/src/cli/login.ts`: `pairKey`; `run.ts`: `connect` in `OWN`)

```
diversify connect [--profile <name>] [--scope read|control|admin|full] [--name <label>] [--url <url>] [--allow-plain-http]
```

- Always saves under a profile (default `agent`), never as the engine's default sign-in: a key must not replace the owner's session.
- A profile that already holds a key for that engine: exit 2, `profile_in_use`, with "use another name, or `diversify logout --profile
  <name>` (the key itself is revoked in the panel)".
- Plain http to a host that is not loopback: refused (exit 2) unless `--allow-plain-http`; the key would cross the network in clear.
- Prints to stderr: `Open <url>/settings/integrations#connect=<CODE> and approve the code <CODE>. Waiting…`, then polls as `login` does
  (the same handling of a restart, a lost answer and Ctrl+C).
- `approved_key`: `checkWritable` was done before starting; the key is saved, then `/api/whoami` confirms it;
  `Connected to <url> (profile <name>) with an API key (<scope>).` The key is never written to stdout or stderr.
- A 400 on start from an engine that does not know `grant`: `server_too_old`, with "update the engine, or make a key in the panel and
  run diversify login --key --profile <name>". A session in answer to a key request: end it (`/api/auth/logout`) and fail with `protocol`.
- `diversify mcp add <client>` and `mcp config <client>`: when the profile has no key and a terminal is there, run `pairKey` first
  (scope `read` unless `--scope`), then go on. Without a terminal: the step 1 refusal.

**Panel** (`apps/web/src/features/settings/`)

- `connect-approval.tsx` (new): opened by `/settings/integrations#connect=XXXX-XXXX` or by a code typed into the Connect card. After
  `lookup`: who asks (name, address, when), the code to compare, a name field (the client's name), the scope control of the key form
  (the asked scope chosen, `read` when none), bounds under "Limits (optional)" (`KeyBoundsFields`), then Approve and Deny. Nothing is
  approved by opening the link. `full` opens `MasterPasswordDialog`. After success: a toast, and the keys list is read again (at once
  and after 3 seconds: the row appears when the terminal collects the key).
- `terminal-section.tsx`: a code whose `grant` is `key` is not confirmed there; it links to the card ("This code asks for an API key").
  The card does the reverse for a `session` code.
- Copy, in `en.ts` and `uk.ts`, short: title "Connect a client", the question "Give *name* (address) an API key?", "Compare the code
  with the one in the terminal", "The key goes to that machine and is never shown".

**Tests**

- `apps/server/test/auth/device-login.test.ts`: key grant end to end (start, lookup shows grant and scope, approve, token gives a key
  that `/api/whoami` accepts with the chosen scope and bounds); answer given once; `full` without and with the password, and before a
  vault exists; `wrong_grant` both ways; unknown strategy and past expiry; approver removed before the poll; expiry; a session grant
  never returns a key; an old-style start (no `grant`) is unchanged; the audit event; rate limits.
- `apps/server/test/apikey-audit.test.ts` or beside it: `issueKey` logs as before for the panel's route.
- `apps/mcp/test/cli-profiles.test.ts`: `connect` saves under the profile, refuses a used one, refuses plain http, handles
  `server_too_old`, never prints the key (search stdout and stderr for it); `mcp add` pairs when the profile is empty.
- `apps/mcp/test/agent-journey.test.ts`: the journey starts with `connect` instead of a key handed in.
- Panel: unit test of the hash parser; e2e `integrations.spec.ts` in `mock` and `mobile`: link opens the dialog, scope preselected,
  approve calls the route with the body, a `session` code is sent to Account. Look at 360 px.

**Docs**: `docs/THREAT_MODEL.md` (Authentication: the key grant, what holds it), `docs/design/cli.md` (Signing in: a third row),
`docs/design/auth-flow.md`, `apps/mcp/README.md` (Setup becomes two commands), `README.md`, `docs/AI_AGENTS.ru.md`, `CHANGELOG.md`.

**Done when**: on an empty profile, `diversify mcp add claude-code` and one approval in the panel give Claude Code a working `read`
server; the key appears in Settings with "paired" in its audit entry; no key was shown, typed or pasted anywhere.

### Step 5. The panel's Connect card

No decision needed for the commands; the code field arrives with step 4.

- `integrations-model.ts`: `mcpTemplate` is replaced by `mcpClientEntry` from `packages/shared` for the "By hand" view, and by plain
  commands for the main view. `McpClient` becomes `McpClientId`.
- `mcp-snippet.tsx`: tabs for the six clients. Main view, one line each, no placeholder: `diversify mcp add <client>`. Under it two
  disclosures: "On another computer" (`diversify mcp config <client> --via-ssh you@this-box`, run here, paste the result there) and
  "By hand" (today's template with a key, kept for scripts and containers). One muted line: "No `diversify` command? See Install."
  linking to the help topic.
- Tests: the model's unit tests; `integrations.spec.ts` (mock, mobile): each tab copies a line without `<` or `/path/to`.
- Docs: the help topic `ai-agents`.

**Done when**: nothing in the card needs editing after it is copied.

### Step 6. Papers

- `docs/design/tunnels.md`: new status line (below). `docs/design/agent-platform.md`: decision 3 points here. `HANDOFF.md`: an entry.
  `docs/research/2026-12-24-ai-agents.ru.md`, item 6 ("Раздача"): the launcher and pairing are done, npm is still open.
- README pictures: the "how it works" diagram names how agents connect; if its text mentions a key in the client's config, change it
  with `pnpm diagrams` in the same commit and look at both themes.

## As built

2026-12-24. Differences from the steps above:

- `mcp add` and `mcp config` ask for the key themselves when a person is at the terminal and none is saved, hidden, instead of refusing. Without a
  terminal they refuse as written.
- With Node the entry names that very Node and `cli.ts`, not the launcher: `ssh` and desktop programs start with a short `PATH`, where the launcher would
  not find a Node from nvm. The cost: after Node has moved, `mcp add` is run again. `DIVERSIFY_LAUNCHER` is therefore set for Docker only.
- `diversify-mcp` with both `DIVERSIFY_API_KEY` and `DIVERSIFY_PROFILE` uses the key, as it always did; `diversify mcp serve` refuses the two together.
- Over HTTP a profile is warned about, like a key in the environment, not refused.
- An unusual `DIVERSIFY_CONFIG_DIR` or `XDG_CONFIG_HOME` goes into the entry, or the client would not find the key.
- In a container there is no `claude` to run, so `mcp add claude-code` prints the line instead.
- The panel lists the clients in a select: six do not fit a row on a phone.
- Step 4: the option is `--access` (`--scope` is Claude Code's own), and `full` is what is asked for by default. The request outlives the command
  (`pending.json`); without a terminal the wait is 50 seconds and ends with exit code 75. The key's own daily limits are filled in with the shared
  ones, to be lowered. A code typed on the wrong page of the panel is taken to the right one.

Checked by hand on Linux: `claude mcp add` and `claude mcp list` ("Connected"); a real `sshd` with the printed `authorized_keys` line, where a request for
another command still got the MCP server; the launcher against a container with a read-only root and no capabilities, whose new volume belonged to `node`
(the lines of the Dockerfile and compose file that matter, not a full image build). Not checked: macOS, Windows, and the clients other than Claude Code.

## What happens to tunnels.md

It stays, with a new first line: "Status: narrowed by [connect.md](connect.md), 2026-12-24. Own machines connect without a tunnel
(stdio, also over SSH). What remains here: a hosted client and the panel on a phone." Its options table, its line between
"centralisation of reachability" and "centralisation of plaintext", the separate listener and the rule that the server never starts a
tunnel binary all stand. Three things change:

1. Its pairing (phase 2) is step 4 here, on the existing listener, for keys. A tunnel listener would use the same flow.
2. "Cloud clients expect OAuth" is no longer the general case: Claude takes a key in a request header [5]. OAuth moves behind the
   first client that proves it can't.
3. The MCP endpoint for a hosted client is the existing `--http` process, not a new listener inside the engine. The engine's port is
   never published for a hosted client.

Existing setups keep working with no action: `DIVERSIFY_API_KEY` in a client's config, `diversify-mcp`, `accrue-mcp` (until 0.4.0),
the compose `mcp` profile, the shell function from the old README, `DIVERSIFY_TUNNEL` and whatever tunnel an owner runs by hand. No
default changes: the engine still binds `127.0.0.1`, MCP over HTTP is still off unless started and loopback unless `--allow-remote`.

## Later (not in this round)

| What | Needs | Notes |
|---|---|---|
| A public path for hosted clients | decision 1 | Compose profile with a sidecar whose TLS ends on the box (tunnels.md phase 4), pointed at `mcp serve --http` only. Before it: `--max-scope read\|control` on `mcp serve --http`, which refuses a higher key at the door (it reads the scope from `/api/whoami` already). Keys for it: bounded, with an end. That flag opens nothing and may be built ahead. |
| OAuth 2.1 (RFC 9728 metadata, CIMD, PKCE, audience check [3]) | decision 1, and a client that can't send a header | The consent page is step 4's approval screen. |
| npm package, MCP registry entry | decision 2 | Then `npx`, a `.mcpb` for Claude Desktop and a plugin from this repo follow cheaply. |
| The panel on a phone: private-network sidecar (tunnels.md phase 3) | decision 3 | Passkeys and `Secure` cookies need the https name. |
| A bundle the engine serves (`/cli`) | none; a bundler in the build | The client always matches the engine's version, which matters: an older CLI can't read a calendar schedule. |
| Windows launcher (`bin/diversify.cmd`) | none | |
| `connect` straight from an owner's terminal session (no code) | none | `create-api-key` exists; this only saves the result into a profile unseen. |
| A cloud session's `.mcp.json` entry with the key as a network secret [6] | decision 1 | Not verified that the secret reaches the MCP client's requests. |

## Decisions for the owner

| # | Question | Recommendation | Until answered |
|---|---|---|---|
| A | May a client get its API key by pairing (a code in the terminal, approved in the panel with scope and bounds), on today's loopback listener? It adds a second way for a key to come into being. No money rule changes: only the owner approves, `full` takes the master password, bounds apply. tunnels.md had put pairing behind your approval, so it is asked. | Yes, with the password for `full` only, as key creation today. Say if every scope should take it. | **Answered 2026-12-24: yes.** Built, the password for `full` only. |
| 1 | May MCP be reached from outside the home network (`agent-platform.md`, decision 3)? | Only the MCP endpoint, only through a path whose TLS ends on the box, keys up to `control`, bounded and with an end. First try the three answers that need no endpoint. | Nothing listens beyond loopback. `--max-scope` may be built. |
| 2 | Publish the client to npm and the MCP registry? | Yes, after steps 1 to 4 have been used for a while; an account with 2FA and provenance. | The launcher from the checkout. |
| 3 | The panel on a phone through a private network (tunnels.md, phase 3)? | Yes, Tailscale Serve as tunnels.md says; never a public tunnel for the panel. | Telegram; the loopback panel. |

Under `AGENTS.md` none of steps 1 to 6 needs a decision before code: no step lets a key turn on live trading or lane transfers, moves
money, widens a scope or a bound, or changes what a withdrawal may take. Question A is asked because it changes how a credential is
handed out, and decisions 1 to 3 because they open the engine to the outside or to a third party.
