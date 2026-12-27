# Connect an AI to diversify

diversify runs on your server. The AI runs on your laptop, or on its maker's computers. This page connects them; it takes about five minutes.

**The easiest way is the guide in the panel:** *Settings › Agents & API keys › Connect your AI*. It writes every line below with your own names, shows when the
AI asks for access and says when it is connected. По-русски: [CONNECT_AI.ru.md](CONNECT_AI.ru.md).

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="media/framed/connect-ask-dark.png">
        <img alt="The guide in the panel: an AI on another computer asks for access, and its code is typed in" src="media/framed/connect-ask.png">
      </picture>
      <p align="center"><sub>1. It asks, you type its code</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="media/framed/connect-done-dark.png">
        <img alt="The guide in the panel: every step done, Claude Code is connected" src="media/framed/connect-done.png">
      </picture>
      <p align="center"><sub>2. Connected</sub></p>
    </td>
  </tr>
</table>

| Where the AI runs | Go to |
|---|---|
| On another computer: Claude Code, Codex, Cursor, VS Code, Gemini, Claude Desktop | [A. Over SSH](#a-another-computer-over-ssh), or [B. By your https address](#b-another-computer-by-your-https-address) |
| In the ChatGPT or Claude app, or on their sites | [C. The app](#c-the-chatgpt-or-claude-app) |
| On the server itself | [D. The same server](#d-the-same-server) |

`localhost` and `127.0.0.1` always mean the computer a line is run on. On your laptop they lead to the laptop, not to diversify.

## A. Another computer, over SSH

Nothing to install and nothing to open. You need to sign in to the server with an SSH **key** (`ssh me@server` works without a password) and that user must be
allowed to run `docker`. Replace `me@server` with yours.

**1. Ask for access.** On the laptop:

```sh
ssh me@server docker exec -i diversify node apps/mcp/src/cli.ts connect --profile claude-code-laptop --timeout 10m
```

It shows a code and waits.

**2. Approve.** In the panel type the code, choose the access and enter the master password.

**3. Add diversify to the AI.** On the laptop, for Claude Code:

```sh
claude mcp add diversify --scope user -- ssh -T -o BatchMode=yes me@server -- docker exec -i diversify node apps/mcp/src/cli.ts mcp serve --profile claude-code-laptop
```

For the others the panel gives the text and the name of the file it goes into.

**4. Try it.** Start the AI again and say: *Use diversify: show my overview.*

The key stays on the server; the laptop never has it.

> **An AI that may run commands on your laptop can use your SSH key too**, and with it the whole server, whatever access you chose here. If that is more than
> you want to give, take [way B](#b-another-computer-by-your-https-address): there the laptop holds nothing but its own diversify key. On a computer that isn't yours, use an SSH key made
> for this alone and put the line from the panel before it in the server's `~/.ssh/authorized_keys`: that key then starts this connection and nothing else.

## B. Another computer, by your https address

For those whose panel opens at a private https address, for example through [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve). The laptop needs
[Node 24](https://nodejs.org) or newer. Replace the address with yours.

```sh
npm install -g https://box.tailnet.ts.net/cli/diversify.tgz
diversify agent setup claude-code --url https://box.tailnet.ts.net --profile claude-code-laptop
```

The second line shows a code. Approve it in the panel, then try it as above. The laptop has the whole `diversify` command now: `diversify portfolio`.
To update it, run the first line again (`npm update -g` can't: the package is on your server, not on npm).

To have such an address: `tailscale serve --bg 8787` on the server, then in `.env` add the name to `DIVERSIFY_ALLOWED_HOSTS` (several are
separated by commas: keep those that are there) and set `DIVERSIFY_COOKIE_SECURE=true`, and `docker compose up -d`. A restart locks the vault: enter the master password again. Keep the address private. The engine
holds your wallets' keys and doesn't belong on the open internet; plain `http` would show your key to the network.

## C. The ChatGPT or Claude app

These run on their makers' computers and need a public address. diversify opens a separate door for them: only for AI, only for keys made for it, with an end and
daily limits. The panel and the wallets stay private. The guide in the panel asks which way you want (Tailscale Funnel, your own domain, or OpenAI's tunnel) and
gives the lines; every step is in [HOSTED_APPS.md](HOSTED_APPS.md).

## D. The same server

Steps A.1 to A.4 without `ssh me@server`. From the project's folder one line does it all: `./bin/diversify agent setup claude-code`.

## What the AI may do

You choose at the approval, and can change or revoke it any time.

| Access | The AI can |
|---|---|
| `read` | look at everything |
| `control` | also switch strategies on and off, and stop everything |
| `admin` | also change baskets and strategies, and buy, within a daily limit |
| `full` | also send and convert free money to your own wallets and address book, within a daily limit |

**Even a `full` key can't** turn on real trading, move money between chains, add a recipient, make a key or open the vault. That stays yours.

## If it doesn't work

| You see | Do |
|---|---|
| `Permission denied (publickey)` | Set up an SSH key: `ssh-keygen`, then `ssh-copy-id me@server`. The AI can't type a password |
| `permission denied` from docker | This user may not run docker: on the server `sudo usermod -aG docker $USER`, then sign in again. It gives that user control of the server |
| `docker: command not found` | Use its full path (`which docker` on the server) |
| `No such container` | The engine has another name or isn't running: `docker ps` |
| `Cannot reach diversify at http://127.0.0.1:8787` | The line ran without `--url`: it looked for diversify on the laptop |
| `Unknown host name` or 421 | Add the name to `DIVERSIFY_ALLOWED_HOSTS` in `.env`, then `docker compose up -d` |
| The code expired | Run the same line again. A code lasts 10 minutes |
| Approved, but the AI knows nothing of diversify | Start the AI again. In Claude Code `/mcp` shows whether it is connected |
| It is connected but can't buy | Ask it: *What is in the way of a buy?* |
