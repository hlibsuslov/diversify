# ADR 0023: Hosted AI apps come in by a public door of their own

- Status: accepted
- Date: 2026-12-24
- Extends: ADR 0009 (scopes), ADR 0020 (bounds of one key). Answers decision 1 of [connect.md](../design/connect.md).
- Scope: `packages/shared/src/hosted-clients.ts`, `key-bounds.ts`; `apps/server/src/api` (`key-issue.ts`, `device-login.ts`, `routes-device.ts`,
  `http.ts`); `apps/mcp/src` (`oauth.ts`, `http.ts`); `docker-compose.yml`, `deploy/`; the panel's Integrations page
- The owner asked for it on 2026-12-24: managing diversify from an ordinary ChatGPT or Claude account is the usual case, by a public IP, a domain or
  otherwise, and the details were left to the engineer.

## Context

ChatGPT and claude.ai call an MCP server from their makers' networks. Being in the owner's home network changes nothing for them, and a key without an
address is no use. So something must be reachable from the internet, beside an engine that holds the wallets' keys.

What the vendors take (read 2026-12-24): Claude's custom connectors take OAuth or a fixed header, need port 443, IPv4 and a valid certificate
(claude.com/docs/connectors). ChatGPT takes OAuth or no sign-in at a public address, never a fixed key, or a connection through OpenAI's own tunnel client
(developers.openai.com/plugins/build/auth, github.com/openai/tunnel-client v0.0.23).

## Decision

1. **A second process, not the engine.** The public door is the MCP server started with `--door`. It holds no key and no data. The engine and the panel
   stay on loopback. Only the MCP address and the sign-in are passed on; the proxies share no network with the engine.
2. **Off until the owner starts it.** `DIVERSIFY_PUBLIC_MCP_HOST` names the door and opens nothing.
3. **Only keys made for the internet pass it** (`api_keys.remote`). The door marks its requests and the engine then refuses every other key and any
   session. The mark only takes away, so forging it gains nothing.
4. **Such a key is always held**: an end within 90 days, its own daily limit on buying (`admin`, `full`) and on sending (`full`). The server refuses one
   without them, at creation and at every change. Making or widening it takes the master password whatever its scope: it works from anywhere.
5. **`full` is allowed.** The owner wants an app to do what an agent at home does (`agent-access.md`). The limits hold it, not the app's own questions: an app may run a
   writing tool without asking. The money rules of AGENTS.md are untouched: no key turns on live trading or moves money between chains.
6. **Sign-in is a one-time code from the panel**, pasted on the door's page. The owner never signs in or types the master password at a public
   address. The code is 256 bits, lives 10 minutes, and gives its key only to the app it was made for.
7. **Apps are pinned**: ChatGPT and Claude, by their client id and their callback. No registration, and the door fetches nothing a stranger names.
8. **TLS ends on the owner's machine**: Tailscale Funnel or Caddy. OpenAI's tunnel is the exception, and shows OpenAI only what ChatGPT reads anyway.

## Where this leaves the OAuth and MCP specifications

- The access token is the API key itself, with its end as `expires_in`. OAuth 2.1 advises short-lived tokens. One place to see and revoke, and limits the engine enforces, were
  worth more here than a second kind of credential. There is no refresh token: after the end the owner connects again.
- Client ID Metadata Documents are advertised, but only the two pinned ones are accepted and none is fetched. If a vendor changes its id or callback, sign-in stops until the
  table is updated: it fails closed.

## Consequences

- The key is made when the code is pasted, so that a wrong code is told on the page. If the app then never fetches it, a key nobody holds stays in the list until
  it ends or is revoked: its "last used" stays empty.
- A stranger can knock: the door limits what reaches the engine, asks it about a key before it reads a request, and the engine never hears of a badly
  shaped one. A key the engine accepted once never waits among strangers. Someone with enough traffic can still make the door unreachable. Trading, the panel and Telegram don't go through it.
- An app that needs dynamic registration can't connect (the Gemini app; probably Grok).
- Unproven until the owner tries: real accounts, Funnel, a certificate, OpenAI's tunnel.

## Rejected

- **Publishing the engine or the panel**: the process with the wallets' keys would parse strangers' requests.
- **Cloudflare Tunnel, ngrok**: they end TLS and would read a key that can spend.
- **A relay run by this project**: it would see everyone's keys.
- **Opening a port by UPnP**: it opens the owner's network without them seeing it.
- **Only a fixed key in the app**: ChatGPT doesn't take one, and the owner would copy a long-lived secret by hand.
- **An allowlist of the vendors' addresses, on by default**: the lists change, and an address proves only the vendor, not whose account it is.
