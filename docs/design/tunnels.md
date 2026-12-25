# Local install and tunnels: reaching the panel and MCP from outside

Status: **narrowed by [connect.md](connect.md), 2026-12-24.** Own machines connect without a tunnel: stdio, also over SSH. What remains here is a
hosted client and the panel on a phone, and that **waits for the owner** (issue #69). Built so far: the `DIVERSIFY_TUNNEL` flag (off by default), which only
refuses unsafe settings and opens nothing. Everything else here is the plan.

**The hosted client is built, 2026-12-24**, by [ADR 0023](../adr/0023-a-public-door-for-hosted-apps.md); setup: [HOSTED_APPS.md](../HOSTED_APPS.md). What was read then
corrects this page: Claude and ChatGPT call port 443, so Funnel must use 443 and not 8443 or 10000; with a node of its own in a container only the paths
that are mounted answer; Tailscale documents Funnel in Docker through `TS_SERVE_CONFIG`. The door takes any scope within the bounds of ADR 0023, not `read` alone,
and a one-time code from the panel replaces the pairing described here.

## Problem

diversify runs on the owner's machine. The panel listens on `127.0.0.1:8787`; the README and `docker-compose.yml` say to
reach it from elsewhere only through an SSH tunnel or a private network (Tailscale, WireGuard), never the open internet.
The MCP server (`apps/mcp`) is a **stdio** process on the client's machine that calls the HTTP API with a Bearer API key
(`DIVERSIFY_URL`, `DIVERSIFY_API_KEY`). So:

- an MCP client on another machine needs the API reachable over the network;
- a cloud MCP client (a web chat connector) needs a public HTTPS URL and an MCP endpoint over HTTP, which the repo does not
  have yet (direction 9);
- today this is done with a tunnel set up by hand on the server, outside the repo: undocumented, unaudited, and every owner
  has to repeat it.

Goal: a local install where the owner turns on outside access in one step, nothing is exposed until they do, every remote
device or client is approved by the owner, can be revoked, and is logged.

## Options

Facts are from the vendors' docs, read 2026-12-18 (links below the table).

| | Setup without manual steps | Cost | Who sees plaintext | Third party | Auth at the edge | Stability | Windows / Linux / Docker |
|---|---|---|---|---|---|---|---|
| **Cloudflare quick tunnel** (`cloudflared tunnel --url`) | Best: no account, no domain [1] | Free | Cloudflare (TLS ends at its edge [3]) | Cloudflare | None for non-browser clients [1] | "For testing and development", no uptime guarantee, random host name each start, 200 in-flight requests, **no SSE** [1] | Yes / yes / yes [4] |
| **Cloudflare named tunnel** | Account + a domain on Cloudflare, then one token (`tunnel run --token`) [2] | Free plan includes tunnels and Access up to 50 users [5] | Cloudflare [3] | Cloudflare, plus DNS | Cloudflare Access: IdP login, service tokens (`CF-Access-Client-Id/Secret` headers) for clients [5][6] | Production grade, outbound-only connections to several data centres [2] | Yes / yes / yes (`cloudflare/cloudflared`) [4] |
| **Tailscale Serve** (tailnet only) | Account, one auth key or login per device | Personal plan free, 6 users, non-commercial [9] | Nobody else: WireGuard end to end | Tailscale coordination server (keys, not traffic) | Tailnet membership; `Tailscale-User-Login` header [8] | Good; devices must run Tailscale | Yes / yes / yes (`TS_USERSPACE`) [10] |
| **Tailscale Funnel** (public) | Same as Serve, plus a `funnel` attribute in the policy | Free on all plans [7] | **Only the box**: the relay "cannot decrypt", TLS ends on the device [7] | Tailscale relay | None at the edge (no identity headers for Funnel [8]); the app must authenticate | **Beta**, non-configurable bandwidth limits, ports 443/8443/10000 only, a whole port becomes public (not a path), `*.ts.net` name only [7] | Yes / yes / Docker unconfirmed for Funnel |
| **ngrok** | Account + authtoken [12] | Free: 1 auto-assigned domain, 1 GB/month, **20,000 HTTP requests/month**, then usage stops [11] | ngrok (TLS ends at its edge on Free [11]) | ngrok | OAuth capped at 3 users on Free; traffic policy and IP rules paid [11] | Fine, but the Free quota runs out for a polling panel | Yes / yes / Docker unconfirmed |
| **frp** (own relay) | Own server running `frps`, shared token in both configs [13] | A VPS (~EUR 4–5/month) | The VPS if it terminates TLS; nobody if the box terminates (`https2http` plugin on the client) [13] | None (your VPS host) | Token or OIDC between client and relay; app auth on top [13] | Depends on your VPS; v2 will break v1 configs [13] | Yes / yes / yes; some antivirus flags `frpc` [13] |
| **WireGuard + own VPS** | VPS, keys exchanged by hand ("out of scope" for WireGuard [14]), reverse proxy and TLS | A VPS | The VPS, unless it only forwards TCP and the box terminates TLS | None | Your reverse proxy | As good as your VPS | Yes / yes / yes [14] |
| **No tunnel** (loopback, LAN, SSH `-L`) | Nothing to set up | Free | Nobody | None | Existing sign-in | Works only where the owner is | Yes |

Sources (read 2026-12-18): [1] https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/
· [2] https://developers.cloudflare.com/tunnel/get-started/, https://developers.cloudflare.com/tunnel/concepts/routing/
· [3] https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/ (two TLS connections: visitor to Cloudflare, Cloudflare
to origin; WAF and caching apply in between) · [4] https://developers.cloudflare.com/tunnel/downloads/
· [5] https://www.cloudflare.com/plans/zero-trust-services/ · [6] https://developers.cloudflare.com/cloudflare-one/identity/service-tokens/
· [7] https://tailscale.com/kb/1223/funnel · [8] https://tailscale.com/kb/1312/serve · [9] https://tailscale.com/pricing
· [10] https://tailscale.com/kb/1282/docker, https://tailscale.com/kb/1112/userspace-networking · [11] https://ngrok.com/pricing,
https://ngrok.com/docs/pricing-limits.md · [12] https://ngrok.com/docs · [13] https://github.com/fatedier/frp · [14] https://www.wireguard.com/

Ruled out: **quick tunnels** (no SSE, which MCP over HTTP streams with; a new random name each start breaks the host
allowlist and passkeys, which are bound to the host name; "testing only"), **ngrok Free** (a panel that polls spends 20,000
requests a month in days; TLS ends at ngrok). No option is truly zero-step: everything except quick tunnels needs the owner to
log in to an account once.

## The trade-off: a little centralisation against non-custody

No option moves keys or signing off the box: the vault, the live gates, the limits and the address book work the same with a
tunnel. What a tunnel adds is **a party on the path**:

- **Availability**: the provider can cut access. That stops remote control only; the engine keeps buying locally, and the
  owner keeps the loopback panel and SSH.
- **Confidentiality** (the real cost): where TLS ends at the provider's edge (Cloudflare, ngrok), the provider sees in
  plaintext everything the panel sends: balances, addresses, history, the session cookie, API keys, and **anything typed in
  the panel**: the master password at unlock and key reveal, the confirmation phrase for live. A provider or anyone who
  compromises its edge could replay a session within its powers (withdraw to address-book entries, switch to live when
  allowed), and with the password, unlock and reveal keys. That is custody by a third party in all but name.
- Where TLS ends on the box (Tailscale Serve and Funnel, frp or WireGuard forwarding raw TCP), the provider sees only
  encrypted bytes and who connects when.

So the line: **centralisation of reachability is acceptable; centralisation of plaintext is not, for anything that carries a
secret or owner powers.**

## Recommendation

1. **Default stays "no tunnel".** `DIVERSIFY_TUNNEL=false`; nothing listens beyond loopback.
2. **The panel remotely: Tailscale Serve only** (tailnet-private, end-to-end encrypted, HTTPS name for passkeys, which
   ADR 0001 already plans for). The panel is never put on a public tunnel.
3. **MCP for the owner's own machines** (Claude Code, Codex on a laptop): the same Serve name, API key as today.
4. **MCP for cloud clients** (a public URL is unavoidable): **Tailscale Funnel on a port of its own**, TLS ending on the box,
   after direction 9 adds an HTTP MCP endpoint. Funnel opens a whole port, not a path: "If the most recent command to
   configure the port was `funnel`, then the port will be completely public", and one port cannot be Serve and Funnel at the
   same time ([7], read 2026-12-18). So the panel stays on Serve (443) and Funnel points at the tunnel listener (8443 or
   10000), which answers only the routes listed below. Each client is paired and scoped.
5. **Cloudflare named tunnel + Access** documented as the alternative for owners who already run their DNS there and accept
   that Cloudflare sees the traffic: **`read` clients only**. A bearer token passes Cloudflare's edge in clear, so by the
   line above nothing that can change a strategy or the kill switch goes through it.
6. **The server never starts a tunnel binary itself.** The tunnel runs as a sidecar (a Docker Compose profile, or the
   Tailscale app on a desktop install), so the server keeps its read-only, no-capabilities container, and turning it off is
   stopping one container.

## Access model

**Who connects with what**

| Client | Credential | Through | Powers |
|---|---|---|---|
| Owner's browser | Wallet sign-in → session cookie (`Secure`, `SameSite=Strict`) | Loopback, or Serve | Owner, minus the local-only actions below when remote |
| MCP on the owner's machine | API key (`read` / `control` / `admin`) | Loopback, or Serve | The key's scope; owner-only routes refused as today |
| Cloud MCP client | Per-client bearer token from pairing (never a cookie) | Funnel: tunnel listener only | `read` by default, at most `control` (question for the owner) |
| Cloud MCP client via Cloudflare | Same | Cloudflare: tunnel listener only | `read` only |
| Telegram | Bound user id | Telegram's servers (outbound) | Unchanged |

**A separate listener for the tunnel.** The tunnel points at its own port (e.g. 8788), never at 8787. A request's origin is
then decided by the socket it arrived on, which a client cannot forge. The `Host` header can't do this job: loopback names
always pass the Host check (`hostAllowed` in `api/http.ts`), so a client through a tunnel can send `Host: localhost`; the
allowlist stops DNS rebinding in a browser, it does not tell tunnel traffic from local. On the tunnel listener:

- **an allowlist, not a denylist**: only the MCP endpoint and the pairing routes (`POST /api/pair`, its poll) are routed;
  every other path, the panel's files included, is 404. New routes are closed there until added on purpose;
- **bearer tokens only**: the session cookie is ignored and never set, so a stolen or replayed owner session is useless
  there, and no owner-only route can be reached through it;
- `DIVERSIFY_AUTH=none` can never apply (already enforced by the flag's validation);
- the owner-only and secret-typing actions (vault unlock with the password, key and phrase reveal, backup, password change,
  the live switch, address-book writes, API-key and client management, wallet linking, turning the kill switch off) are not
  on the allowlist; they stay on loopback and Serve;
- **rate limits have their own bucket per listener**: today every tunnelled request looks like `127.0.0.1` (`trustProxy` is
  off), so it would share the owner's 20/min sign-in and key limits (`routes-admin.ts`, `routes-keys.ts`). Unauthenticated
  routes (pairing) are limited per listener and per client address, authenticated ones per token;
- the client address is read only on this listener, only from the provider's own header (`Cf-Connecting-IP` for Cloudflare)
  or the rightmost `X-Forwarded-For` entry added by the local connector (Funnel's headers are not documented [7][8]: to be
  measured), and is used for the audit log and rate limits, **never for authorization**;
- pairing is refused while no owner exists (the one-time setup code is only for the box).

**Approving a new device or client (pairing).** The same shape as the Telegram binding, which the owner already uses:

1. The client calls `POST /api/pair` with a name. The server answers with a **request secret** (32 random bytes, returned
   once, stored as a hash) and a short **display code** (8 characters, 10 minutes). The display code is not a credential: it
   is kept in plain text only so the panel can show it, and only lets the owner match the two screens. `POST /api/pair` is
   rate-limited per listener and per client address, and at most 5 requests may be pending at once (the oldest expires first).
2. The **local** panel (Settings → Access) shows the pending request with the code, the client's name, address and user
   agent; the owner compares the code with what the client shows, picks the scope (default `read`) and approves or denies.
3. The client polls with its request secret, which binds the answer to the client that asked; once approved it receives its
   token once (stored hashed, like `api_keys`, with name, scope, created, last used, last address). The request is then
   consumed.

For cloud MCP clients that expect OAuth, the same approval screen becomes the consent step of the MCP authorization flow;
which flow the clients need is checked in direction 9.

**Revocation.** One list of everything that can connect: sessions (per device), API keys, paired clients, with last use.
Revoke deletes the row and the next request fails. "Turn remote access off" revokes every remote session and client at once.

**Audit log.** `access.audit` events: tunnel listener up or down, pairing requested, approved, denied, expired, client revoked,
first use from a new address, every refused local-only attempt. Remote mutations carry the client id. Audit entries are kept
by the row cap, like the other `*.audit` events.

**Off by default.** Turning it on is the env flag plus starting the sidecar, both on the box. The panel shows the status and
the public name; it cannot turn the tunnel on (question for the owner).

## Screens (sketch)

Settings → Access, one section:

```
Remote access            Off · Tailscale Serve · box.tailnet.ts.net
Pending (1)              "Claude web" · code 7KQ-2MX · 3 min left        [Approve as read ▾] [Deny]
Connected                Laptop (session) · last used 2 min ago           [Revoke]
                         Codex (API key, control) · yesterday             [Revoke]
                                                                          [Revoke all remote]
```

## Phased plan

| Phase | What | Opens anything? |
|---|---|---|
| 0 (this PR) | This design; `DIVERSIFY_TUNNEL` flag: refuses `AUTH=none`, insecure cookies and an empty host allowlist | No |
| 1 | Separate tunnel listener (off unless the flag is on) with a route allowlist and bearer tokens only, its own rate-limit bucket, client address from the provider's header, sign-in refused before setup, `access.audit` | Only a local port, when the flag is on |
| 2 | Pairing, client tokens, the Access screen, revocation | No |
| 3 | Compose profile with a Tailscale sidecar (Serve), owner docs in `SETUP.ru.md` | Tailnet only |
| 4 | After direction 9: Funnel on its own port, pointed at the tunnel listener; Cloudflare profile as the documented alternative (`read` only) | Public, tunnel listener routes only |

Phases 1 and 2 need the owner's approval of this design; 3 and 4 open access and wait for an explicit "yes".

## Risks

- **TLS-terminating provider** sees secrets and sessions: kept away from the panel by design; the docs say so plainly.
- **Every name in `DIVERSIFY_ALLOWED_HOSTS` is trusted**: the tunnel name joins it; a wrong name there is the owner's to fix.
  Loopback names pass the Host check from anywhere, which is why the tunnel listener, not the Host header, marks remote traffic.
- **Funnel is beta** with unpublished bandwidth limits; Tailscale's free plan is for non-commercial use.
- **Account takeover** at Tailscale or Cloudflare lets an attacker reach the login page and the MCP path, not past them:
  wallet sign-in, pairing and scopes still apply. 2FA on that account is part of the setup.
- **Pairing phishing**: an attacker starts a pairing and asks the owner to approve it. Mitigated by showing the client's name,
  address and code side by side, default `read`, and the audit entry.
- **A paired `control` client** can enable an already configured strategy (gap 3 in `THREAT_MODEL.md`); remote clients
  should not get `admin`.
- **The hand-made tunnel on the server today** is unknown to this design (not inspected: no server access from here); it should
  be replaced by phase 3–4 and removed.

Decisions for the owner are in `docs/tasks/QUESTIONS.md` (2026-12-18, direction 10).
