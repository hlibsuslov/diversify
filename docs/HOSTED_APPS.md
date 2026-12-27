# ChatGPT, Claude and other AI apps on the internet

ChatGPT, the Claude app and similar chats run their connectors on **their makers' computers**. They can't see your home network, even when your phone or
laptop is in it, and a key alone doesn't help: they need an address to call. This page gives them one, for the MCP door and nothing else.

An agent on **your own** computer (Claude Code, Claude Desktop, Codex, Cursor) needs none of this: [CONNECT_AI.md](CONNECT_AI.md).

The panel leads through the same steps and writes the lines for you: *Settings › Agents & API keys*.

In Russian, short: [SETUP.ru.md](SETUP.ru.md), section 6.

## Pick a way

| You have | Use | Works with | What it asks of you |
| --- | --- | --- | --- |
| A computer at home, no public IP (most people) | **Tailscale Funnel** | Claude, ChatGPT, others | a free Tailscale account |
| A public ("white") IP or a server, and a domain | **Caddy** | Claude, ChatGPT, others | a DNS record, port 443 open |
| Only ChatGPT, and nothing published at all | **OpenAI's tunnel** | ChatGPT | an OpenAI Platform account, two secret files |

A public IP alone is not enough: the apps want a name with a valid certificate. A free name (DuckDNS, for example) will do.

**Not tried yet, 2026-12-24.** The door and its sign-in were tested here against simulated clients. No real ChatGPT or Claude account, Funnel, certificate
or OpenAI tunnel was used: this was built where none of them could be reached. Which ChatGPT plans may add an own MCP server is unclear too: OpenAI's help
page named Business, Enterprise and Edu, other pages of theirs name Plus and Pro. Your account shows it: the button in step 3 is there, or it isn't.

## What becomes public

- One name with four paths: `/mcp`, two sign-in descriptions and `/oauth/`. **Never the panel, the engine's API or the wallets.** The engine's port stays on
  this machine.
- The door takes only keys made **for the internet**. Any other key of yours is refused there, even if it leaked.
- Such a key always has an end (90 days at most) and daily limits of its own, and takes your master password to make or to widen. Like any key it can't
  turn on live trading, raise limits, move money between chains or send outside your wallets and address book.
- Whatever the app reads, its maker sees: balances, strategies, history. Give `Read` if you only want to ask questions.
- An app may act without asking you first, depending on its own settings. Count on the key's limits, not on its questions.

Stop it at any time: revoke the key in *Settings › Agents & API keys*, or stop the containers (below).

## 1. Settings for all ways

In `.env`:

```sh
DIVERSIFY_ALLOWED_HOSTS=diversify            # the name the door calls the engine by; append it if the line is there already
DIVERSIFY_PUBLIC_MCP_HOST=mcp.example.com    # your public name from step 2; leave it out for OpenAI's tunnel
```

## 2. Open one of the ways

### Tailscale Funnel (at home)

1. Make an account at tailscale.com. On the DNS page of the admin console turn on MagicDNS and HTTPS certificates, and note your tailnet's name
   (`something.ts.net`).
2. Under *Access controls* the policy must allow Funnel: `"nodeAttrs": [{ "target": ["autogroup:member"], "attr": ["funnel"] }]`.
3. Under *Settings › Keys* make an auth key (one use, no tags).
4. In `.env`: `TS_AUTHKEY=<the key>` and `DIVERSIFY_PUBLIC_MCP_HOST=diversify-mcp.something.ts.net`.
5. `docker compose --profile public-funnel up -d --build`
6. On the *Machines* page turn off key expiry for `diversify-mcp`, or it signs out after some months. Then remove `TS_AUTHKEY` from `.env`.

Tailscale passes on encrypted bytes; the certificate and its key stay in the container. Funnel is a beta of theirs. If the machine was given another name
(`diversify-mcp-1`), use that one.

### Caddy (public IP and a domain)

1. Point a name at your IP (an `A` record). With a changing IP use a dynamic DNS name.
2. On the router forward TCP port 443 to this machine, and open it in the firewall. Port 80 isn't needed.
3. `DIVERSIFY_PUBLIC_MCP_HOST=<the name>` in `.env`, then `docker compose --profile public-caddy up -d --build`

If the address your router shows isn't the one a "what is my IP" page shows, your provider shares one IP among many customers (CGNAT) and this way can't
work: take Funnel.

### OpenAI's tunnel (ChatGPT only)

Nothing is published: a small client of OpenAI's calls out from your machine. OpenAI sees the requests, as it does with everything ChatGPT reads.

1. [platform.openai.com](https://platform.openai.com) → organization settings → *Tunnels*: create a tunnel, linked to your organization **and** your ChatGPT
   workspace. Copy its id.
2. Make a restricted API key with *Tunnels: Read + Use*.
3. In diversify: *Settings › Agents & API keys › Connect your AI*, choose the ChatGPT or Claude app and *OpenAI's tunnel*, then *Create a key*.
4. Both secrets as files only the tunnel's user can read:

   ```sh
   mkdir -p secrets
   (umask 077; read -rsp 'OpenAI key: ' k && printf '%s' "$k" > secrets/openai-tunnel.key; echo)
   (umask 077; read -rsp 'diversify key: ' k && printf 'Bearer %s' "$k" > secrets/chatgpt-mcp.header; echo)
   sudo chown 65532 secrets/openai-tunnel.key secrets/chatgpt-mcp.header
   ```
5. `CHATGPT_TUNNEL_ID=<the id>` in `.env`, then `docker compose --profile chatgpt-tunnel up -d --build`

## 3. Connect the app

**Claude** (web, desktop, phone). In diversify open *Connect your AI*, choose the ChatGPT or Claude app and *Claude*, press *Get the code*, choose access and limits, copy the address and the code. In Claude:
*Customize › Connectors › Add custom connector*, paste the address, then *Connect*. A page of **your** address opens: paste the code there.

**ChatGPT, by address.** The same with *ChatGPT*; in ChatGPT on the web: *Plugins › + › Add custom MCP server*, *Server URL*, sign-in *OAuth*.

**ChatGPT, by OpenAI's tunnel.** *Plugins › + › Add custom MCP server*, connection *Tunnel*, pick yours, *No authentication*. There is no code: the key is in
the file.

**Another app** (Copilot Studio, Mistral, Perplexity, n8n and others that can send a header). Press *Another app*, then give it the address and the
header `Authorization: Bearer <key>`. An app that insists on registering itself by OAuth (dynamic registration) isn't supported.

Then ask it for `get_overview`. First try a question, then a small buy in test mode.

The code works once, for 10 minutes. Paste it only on the page at your own address: whoever has it gets the key.

## When it doesn't work

| What you see | Why |
| --- | --- |
| Nothing answers at the address | `docker compose ps`; for Caddy, port 443 from outside (a phone without Wi-Fi); `docker compose logs public-caddy` or `public-funnel` |
| `401` on `https://<name>/mcp` in a browser or with curl | This is right: the door is up and wants a key |
| The app says it can't sign in | `DIVERSIFY_PUBLIC_MCP_HOST` isn't exactly the name in the address |
| "The code didn't work" | Used, older than 10 minutes, or made for the other app: get a new one |
| It worked and stopped | The key ended or was revoked. Get a new code and connect again |
| The app or the door's page says diversify doesn't answer, though the containers are healthy | The engine refuses the door's name for it: `DIVERSIFY_ALLOWED_HOSTS` must contain `diversify` |

To close it: `docker compose --profile public-funnel --profile public-caddy --profile chatgpt-tunnel stop mcp-public public-funnel public-caddy chatgpt-tunnel`.
Your trading goes on.

Why it is built this way: [ADR 0023](adr/0023-a-public-door-for-hosted-apps.md). Threats: [THREAT_MODEL.md](THREAT_MODEL.md).
