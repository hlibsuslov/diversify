# ADR 0030: One guide connects an AI from any computer

- Status: accepted. The owner asked for it on 2026-12-26 ("think the architecture over") and left the details to the engineer
- Date: 2026-12-27
- Extends: ADR 0009 (scopes), ADR 0020 (bounds of one key), ADR 0023 (the public door). No money rule of `AGENTS.md` changes
- Scope: `packages/shared/src/connect-guide.ts`, `mcp-clients.ts`; `apps/server/src/api` (`routes-device.ts`, `device-login.ts`); `apps/mcp/src/cli`;
  Settings › Agents & API keys; `docs/CONNECT_AI.md`

## Context

diversify runs on a server, and the AI client or the terminal on another computer. What the panel offered was written for one machine: a bare
`diversify agent setup`, which is not installed on the second computer and calls 127.0.0.1 there, and a fold with `me@this-computer` to be filled in.
Hosted apps had a second section and their preparation was only in a document. Nothing said how far one had come or whether it worked.

## Decision

1. **One guide, one question first: where does the AI run?** Another computer, the ChatGPT or Claude app, or the server itself. Then two to four steps, each
   with the full text to paste. No placeholder: what the panel doesn't know it asks for in a field.
2. **SSH needs nothing new.** The other computer runs the client in the engine's container over `ssh`. The key stays on the server and nothing listens. It
   is the way offered when the panel has no https address.
3. **https for those who have it.** The commands carry the address the panel is open at, or the name in `DIVERSIFY_ALLOWED_HOSTS` when the panel is open on
   loopback. Plain http is never offered: the key would cross the network in the open. The guide opens nothing: it uses an address that exists.
4. **The engine serves its own client**, `/cli/diversify.tgz`, one bundled file without dependencies or install scripts, made from the same commit as the
   engine. Whoever controls the engine's address controls what is installed, so it is offered only over https. A package on npm would add an account to
   protect and could differ from the engine's version.
5. **The panel shows who is waiting, never the code.** Comparing the code with the screen that asks is what stops a stranger's request (THREAT_MODEL.md).
6. **Done means the AI called.** The MCP server names itself in its User-Agent and the engine remembers when, per key, in memory. A command that only made
   the key is not a connection. The header can be forged by who holds the key, so it is a sign of progress and decides nothing.
7. **"Full access" is the scope `full`.** Live trading, moves between chains, new recipients, keys and the vault stay with the owner, and the guide says
   so in one line.

## Consequences

- **Over SSH the access chosen for the AI binds its diversify key, not the computer.** An AI with a shell there can use the owner's SSH key for anything on the
  server. The guide says so, offers https instead, and gives the `authorized_keys` line that holds a separate SSH key to this one connection.
- The package's name has capital letters, which npm refuses in new packages. Otherwise `npm update -g` would replace it with a stranger's of the same name.
- SSH asks for a key-based sign-in and the right to run `docker` on the server. Over https the other computer needs Node.
- `ssh` gets plain words without quotes, so the same line works in cmd, PowerShell and a POSIX shell.
- Not decided: publishing to npm, and one-click links into the clients.
