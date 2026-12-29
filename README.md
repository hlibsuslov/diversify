<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/mascot/hello.webp">
  <img alt="The diversify mascot, a small blue octopus, waves hello" src="docs/media/mascot/hello-loop.webp" width="160">
</picture>

# diversify

**Self-hosted DCA engine: when money lands on a strategy's address, it buys your basket of crypto and tokenized
stocks on DEXes and sends it to your cold wallet.**

[![CI](https://github.com/hlibsuslov/diversify/actions/workflows/ci.yml/badge.svg)](https://github.com/hlibsuslov/diversify/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/hlibsuslov/diversify?color=2350d6&include_prereleases)](https://github.com/hlibsuslov/diversify/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-2350d6.svg)](LICENSE)
[![Node 24+](https://img.shields.io/badge/node-24%2B-2350d6.svg?logo=nodedotjs&logoColor=white)](#manual-node)
[![Docker](https://img.shields.io/badge/docker-compose-2350d6.svg?logo=docker&logoColor=white)](#docker-compose)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Terminal](#terminal) · [AI agents](#ai-agents) · [Security](#safety-model) · [Three-page PDF](docs/diversify-how-it-works.pdf) · [Docs](docs/ARCHITECTURE.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/home-dark.png">
  <img alt="diversify Home: buys and deposits in the last 30 days, deposit addresses and the tokens you hold" src="docs/media/framed/home.png">
</picture>

> [!WARNING]
> This software signs real transactions once live trading is enabled. It starts in paper mode. Read the
> [safety model](#safety-model) and the [disclaimer](DISCLAIMER.md), test on the simulator and testnets, and start
> with small amounts.

## Why diversify

- **Deposit-triggered DCA.** Not "every Monday" but "money arrived, buy with it": salary, cashback or freelance
  payments sent to a strategy's address are invested automatically, in full or as a set share.
- **Baskets, not single pairs.** Weighted baskets that mix top-1000 crypto and tokenized stocks (xStocks, Ondo, bStocks, Backpack),
  sector rotation, buy-only rebalancing toward target weights at a speed you choose
  ([basket changes](docs/BASKET_CHANGES.md)), and a "keep in stablecoins" share.
- **Your server, your keys.** Runs on a Raspberry Pi or a VPS. Keys are encrypted on your machine and sign locally.
  No hosted backend, no account, no token, no telemetry.
- **Paper first, live on purpose.** Live trading needs a server flag *and* the owner's switch in the panel, both
  re-checked before every signature; caps, simulation and a kill switch stand in front of every trade.
- **Multichain.** Ethereum (Uniswap V3/V2), BNB Smart Chain (PancakeSwap V3/V2), Solana (Jupiter). New chains plug
  in behind one driver interface ([docs/CHAINS.md](docs/CHAINS.md)).
- **Three ways in, one engine.** The panel in a browser, the [`diversify` command](#terminal) in a terminal, and
  [MCP](#ai-agents) for AI agents: the same API, rules and limits behind each.
- **Run by an agent, bounded by you.** With an API key an AI agent researches assets, builds baskets and strategies, funds and
  runs them, follows each buy and repairs what failed. The server holds it to the key's scope and to daily limits; no key can
  go live, move money between chains, add a recipient or touch your keys.
- **One portfolio.** What you hold, what it cost and what it made, by asset, strategy, kind and chain; test trades are never
  added to real ones ([docs/PORTFOLIO.md](docs/PORTFOLIO.md)).

## How it works

<!-- diagram:how-it-works -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/how-it-works-dark.svg">
  <img alt="How diversify works. You (panel, terminal), AI agents (MCP, terminal, each with its own key) and a Telegram bot are held to the same rules. The engine runs on your server: 1, a deposit arrives at the strategy's own address; 2, it is split by the basket's weights; 3, every buy is checked for price, fee and limits and simulated; 4, it is signed on the server, stored and sent. 5, the swap runs on Ethereum (Uniswap V3 · V2), BNB Smart Chain (PancakeSwap V3 · V2), Solana (Jupiter). 6, the swap pays your wallet itself, or the tokens are bought and then sent; without a destination they stay on the strategy's address." src="docs/media/how-it-works.svg">
</picture>
<!-- /diagram -->

1. **Deposit.** You send USDT, USDC or another asset to a strategy. Each strategy has its own address, derived from your
   recovery phrase; it holds the money and signs every swap.
2. **Basket.** The engine sees the deposit and splits it by your target weights over crypto and tokenized stocks.
3. **Checks.** Every buy is checked for price, fee, limits and liquidity, then simulated.
4. **Signature.** Keys sign on your server; the signed transaction is stored before it is sent.
5. **Swap.** On PancakeSwap (BNB Chain), Uniswap (Ethereum) or Jupiter (Solana).
6. **Your wallet.** Where the route provably supports it, the swap itself pays your saved address (a cold wallet from the
   address book): one transaction, no transfer fee, your wallet never signs. Where it can't (for example Solana xStocks on
   Token-2022, which carry a transfer hook), your choice applies: buy to the strategy's address and transfer (one more
   transaction), or wait in the pot and retry. Vault wallets always buy to the vault and transfer. With no destination the
   assets stay on the strategy's address. Details: [docs/DIRECT_DELIVERY.md](docs/DIRECT_DELIVERY.md).

### The path of one buy

<!-- diagram:buy-path -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/buy-path-dark.svg">
  <img alt="The path of one buy. 1, deposit: credited to the strategy's pot, once. 2, time to buy: on each deposit, at a pot size, or on a schedule. 3, plan: the pot split by weights, one buy per token. 4, money: balance, gas reserve, your USD limits. If not: no gas or a spent limit: the strategy pauses. 5, price: an independent price, impact, liquidity, stock rules. If not: only this token waits, the rest goes on. 6, fee: network fee within the share you allow. If not: too dear now: the strategy pauses. 7, delivery: can the swap pay your wallet itself?. If not: neither directly nor by a transfer you allow: it waits. 8, simulation: must give at least the minimum output. If not: fails again and again: the token is set aside. Paper mode ends here: recorded, nothing is signed. 9, last look: live mode, emergency stop, recipient. If not: live mode off: back to the pot. Emergency stop: waits. 10, sign, store, send: sent again if needed, never signed twice. 11, confirmed: in your wallet, or on the strategy's address. The money of a buy that is refused returns to the pot, which buys again by itself." src="docs/media/buy-path.svg">
</picture>
<!-- /diagram -->

When a check holds a buy back, its money goes back to the strategy's pot. A reason of the token (price impact, the independent price
check, stock market rules, liquidity under the minimum, a swap that keeps failing in simulation) sets that token aside for a while and
the rest of the basket goes on; a reason of the strategy (no gas for fees, a fee above the limit, no direct route under *Straight from
the swap*, a spent daily cap) pauses the strategy. The pot buys again by itself; a failed manual buy or transfer can be retried in
*Activity*. Paper mode is the default. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Screenshots

Demo data in paper mode. Light and dark follow your reader; the panel has four color palettes for each (Settings › Account).

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/strategies-dark.png">
        <img alt="Strategies list: each strategy's basket, deposits, schedule and pot" src="docs/media/framed/strategies.png">
      </picture>
      <p align="center"><sub><b>Strategies</b>: basket, schedule and pot of each</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/strategy-dark.png">
        <img alt="Strategy window: the pot on Solana, BNB Chain and Ethereum, the assets and the last buys" src="docs/media/framed/strategy.png">
      </picture>
      <p align="center"><sub><b>Strategy</b>: one pot across three chains</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/baskets-dark.png">
        <img alt="Baskets page: crypto, stocks, funds and gold with their weights and chains" src="docs/media/framed/baskets.png">
      </picture>
      <p align="center"><sub><b>Baskets</b>: crypto, stocks, funds and gold with weights</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/basket-editor-dark.png">
        <img alt="Basket editor: weights, the chain each asset is bought on and what one buy costs" src="docs/media/framed/basket-editor.png">
      </picture>
      <p align="center"><sub><b>Basket editor</b>: weights, chain and cost of a buy</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/portfolio-dark.png">
        <img alt="Portfolio page: what the bought assets are worth against the money put in" src="docs/media/framed/portfolio.png">
      </picture>
      <p align="center"><sub><b>Portfolio</b>: worth against money put in</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/activity-dark.png">
        <img alt="Activity page: buys by day with their assets, chain, strategy and amount" src="docs/media/framed/activity.png">
      </picture>
      <p align="center"><sub><b>Activity</b>: every buy, day by day</sub></p>
    </td>
  </tr>
</table>

<details>
<summary><b>Setting up a strategy, tokens and one buy</b></summary>

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/strategy-wizard-dark.png">
        <img alt="New strategy window at the step When to buy: daily at a set time" src="docs/media/framed/strategy-wizard.png">
      </picture>
      <p align="center"><sub><b>New strategy</b>: six steps, here the schedule</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/deposit-dark.png">
        <img alt="Deposit tab of a strategy: an address with a QR code for each chain" src="docs/media/framed/deposit.png">
      </picture>
      <p align="center"><sub><b>Deposit</b>: the strategy's address on each chain</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/asset-picker-dark.png">
        <img alt="Add tokens window: assets on all chains with their liquidity" src="docs/media/framed/asset-picker.png">
      </picture>
      <p align="center"><sub><b>Add tokens</b>: assets of all chains with liquidity</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/tokens-dark.png">
        <img alt="Tokens page: price, 24h change, liquidity, volume and pair age" src="docs/media/framed/tokens.png">
      </picture>
      <p align="center"><sub><b>Tokens</b>: the catalog with live prices and liquidity</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/token-dark.png">
        <img alt="Token window: availability and the cost of one buy from $10 to $10K" src="docs/media/framed/token.png">
      </picture>
      <p align="center"><sub><b>Token</b>: what a buy costs from $10 to $10K</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/batch-dark.png">
        <img alt="Activity page with one buy open: the assets received and each step" src="docs/media/framed/batch.png">
      </picture>
      <p align="center"><sub><b>One buy</b>: assets received and every step</sub></p>
    </td>
  </tr>
</table>

</details>

<details>
<summary><b>Wallets and settings</b></summary>

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/wallets-dark.png">
        <img alt="Wallets page: receive with a QR code, saved destinations and the wallet hierarchy" src="docs/media/framed/wallets.png">
      </picture>
      <p align="center"><sub><b>Wallets</b>: receive, send, wallets by chain</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/settings-overview-dark.png">
        <img alt="Settings overview: trading mode, limits, cross-chain moves and access at a glance" src="docs/media/framed/settings-overview.png">
      </picture>
      <p align="center"><sub><b>Settings</b>: everything at a glance</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/settings-dark.png">
        <img alt="Trading settings: paper or live mode, emergency stop and spending limits" src="docs/media/framed/settings.png">
      </picture>
      <p align="center"><sub><b>Mode &amp; limits</b>: paper or live, limits, emergency stop</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/connections-dark.png">
        <img alt="Networks and keys: RPC endpoints of each chain and optional service keys" src="docs/media/framed/connections.png">
      </picture>
      <p align="center"><sub><b>Networks &amp; keys</b>: RPC endpoints and service keys</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/telegram-dark.png">
        <img alt="Notifications: the connected Telegram bot and what it reports" src="docs/media/framed/telegram.png">
      </picture>
      <p align="center"><sub><b>Telegram</b>: what the bot reports</sub></p>
    </td>
  </tr>
</table>

</details>

<details>
<summary><b>AI agents</b></summary>

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/connect-ask-dark.png">
        <img alt="Connect your AI: an AI on another computer asks for access and waits for its code" src="docs/media/framed/connect-ask.png">
      </picture>
      <p align="center"><sub><b>Connect your AI</b>: it asks, you approve</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/connect-done-dark.png">
        <img alt="Connect your AI: every step done, Claude Code is connected" src="docs/media/framed/connect-done.png">
      </picture>
      <p align="center"><sub><b>Connected</b>: the AI made its first call</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/connect-ssh-dark.png">
        <img alt="Connect your AI over SSH: the command that asks for access and the code to type" src="docs/media/framed/connect-ssh.png">
      </picture>
      <p align="center"><sub><b>Over SSH</b>: nothing to install there</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/connect-chatgpt-dark.png">
        <img alt="Connect your AI: ChatGPT gets an address and a one-time code" src="docs/media/framed/connect-chatgpt.png">
      </picture>
      <p align="center"><sub><b>ChatGPT or Claude app</b>: an address and a one-time code</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/access-key-dark.png">
        <img alt="Connect ChatGPT window: access level, limits and the master password" src="docs/media/framed/access-key.png">
      </picture>
      <p align="center"><sub><b>Access</b>: what the AI may do, and its limits</sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/media/framed/integrations-dark.png">
        <img alt="Agents and API keys: each key's access, its own limits and last use" src="docs/media/framed/integrations.png">
      </picture>
      <p align="center"><sub><b>Agents &amp; API keys</b>: access and limits of each key</sub></p>
    </td>
  </tr>
</table>

</details>

## Quick start

> [!NOTE]
> **Upgrading from 0.2?** Read [UPGRADING.md](UPGRADING.md) first. The project was called accrue; with Docker the data
> volume has a new name and needs one manual step.

### Docker Compose

```bash
git clone https://github.com/hlibsuslov/diversify && cd diversify && cp .env.example .env && docker compose up -d --build
docker compose logs diversify   # copy the one-time setup code
```

Open http://127.0.0.1:8787, connect an EVM wallet (MetaMask or any EIP-1193 wallet) or Phantom, and enter the setup
code: that wallet becomes the owner. Then set the master password (it encrypts the keys and cannot be recovered) and
back up the recovery phrase.

The panel is published on `127.0.0.1` only. Reach it from another machine through an SSH tunnel or a private
network (Tailscale, WireGuard); never expose the port to the internet. AI agents and the terminal need neither:
[they connect over SSH](#ai-agents).

```bash
ln -s "$PWD/bin/diversify" ~/.local/bin/diversify   # the terminal command; with Docker it needs no Node here
```

### Only when needed (laptop)

The same image and data, started on demand instead of as an always-on service. It catches up with the chains first
and reports readiness; never run both services at once.

```bash
docker compose --profile on-demand up -d --wait   # start
curl -fs http://127.0.0.1:8787/api/ready          # 200 once it has caught up with the chains
docker compose --profile on-demand stop           # stop; waits for work in progress, loses nothing

# or let it stop itself once there is nothing left to do
docker compose --profile on-demand run --rm --service-ports -e DIVERSIFY_EXIT_WHEN_IDLE_SEC=30 diversify-on-demand
```

Measurements behind this mode (RPC calls, catch-up after a gap, memory): [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

### Manual (Node)

Requires Node 24 or newer (26 recommended) and pnpm.

```bash
pnpm install
pnpm --filter @diversify/web build   # or `pnpm dev` for server + Vite with hot reload
pnpm start                        # http://127.0.0.1:8787
```

### Try it without funds

1. **Simulator:** add `mock` to `DIVERSIFY_CHAINS`, create a wallet on *Simulator*, simulate a native deposit for gas,
   create a strategy, simulate another deposit and watch it go quote → sign → confirm → forward.
2. **Paper mode on real chains** (the default): real deposits are detected, quoted on the real DEXes and simulated
   against chain state; nothing is signed.
3. **Testnets:** `sepolia`, `bsc-testnet`, `solana-devnet` (Jupiter is mainnet only).
4. **Tests:** `pnpm test`.

## Configuration

Set in `.env` (see [.env.example](.env.example)); everything else is in the panel's *Settings*.

| Variable | Default | Meaning |
|---|---|---|
| `DIVERSIFY_ALLOW_LIVE` | `false` | Server-side gate for real transactions. Live also needs the panel switch. |
| `DIVERSIFY_CHAINS` | `ethereum,bsc,solana` | Enabled chains: `ethereum`, `bsc`, `solana`, `sepolia`, `bsc-testnet`, `solana-devnet`, `mock` (simulator). |
| `DIVERSIFY_RPC_<CHAIN>` | public endpoints | Your RPC URLs, comma-separated for fallback (`DIVERSIFY_RPC_ETHEREUM`, `_BSC`, `_SOLANA`, `_SEPOLIA`, `_BSC_TESTNET`, `_SOLANA_DEVNET`). Public endpoints are rate-limited; use your own for production. |
| `DIVERSIFY_AUTH` | `wallet` | `wallet` sign-in, or `none` (allowed only on a loopback host). |
| `DIVERSIFY_ADMIN_ADDRESSES` | empty | Owner wallets. Otherwise the first sign-in with the setup code becomes the owner. |
| `DIVERSIFY_HOST` / `DIVERSIFY_PORT` | `127.0.0.1` / `8787` | Listen address. |
| `DIVERSIFY_ALLOWED_HOSTS` | empty | Extra host names the panel answers to, comma-separated (a Tailscale or LAN name). Loopback and `DIVERSIFY_HOST` always work; any other name gets `421`. |
| `DIVERSIFY_CONTAINER` | `diversify` in a container | The engine's container, named in the `docker exec` lines of the panel's setup guide. `docker-compose.yml` sets it. |
| `DIVERSIFY_DATA_DIR` | `./data` | SQLite database location. |
| `DIVERSIFY_WEB_DIR` | the built `apps/web/dist` | Where the panel's files are served from. |
| `DIVERSIFY_MASTER_PASSWORD_FILE` | unset | Auto-unlock after restart. Without it the engine waits for you to unlock. |
| `DIVERSIFY_MODE` | `always` | `always` (a service that stays up) or `on_demand` (catch up with the chains first, readiness at `GET /api/ready`). |
| `DIVERSIFY_EXIT_WHEN_IDLE_SEC` | `0` | In on-demand runs, exit after this many seconds with nothing left to do (`0` = never). |
| `DIVERSIFY_POLL_MS` / `DIVERSIFY_POLL_IDLE_MS` | `4000` / `20000` | Deposit scan interval while active, and while nothing is happening. |
| `DIVERSIFY_SIMULATOR_CONFIRM_MS` | `0` | The simulator only: how long its transactions take to confirm. |
| `DIVERSIFY_PARALLEL_LEGS` / `DIVERSIFY_SWEEP` | `false` / `false` | Solana: up to four buys of one batch at a time; up to six bought tokens forwarded in one transaction ([ADR 0015](docs/adr/0015-parallel-legs-and-sweeps.md)). |
| `DIVERSIFY_SESSION_HOURS` | `12` | Owner session lifetime. |
| `DIVERSIFY_COOKIE_SECURE` | `false` | Set `true` behind HTTPS. |
| `DIVERSIFY_TUNNEL` | `false` | Set `true` when a tunnel publishes the server. Starts nothing; refuses to start without wallet sign-in, `DIVERSIFY_COOKIE_SECURE=true` and the tunnel's name in `DIVERSIFY_ALLOWED_HOSTS`. Design: `docs/design/tunnels.md`. |
| `DIVERSIFY_SHUTDOWN_GRACE_SEC` | `20` | How long a stop waits for scans and trade steps in progress. |
| `DIVERSIFY_EVENT_RETENTION_DAYS` / `DIVERSIFY_EVENT_MAX_ROWS` | `30` / `50000` | Event log retention; audit entries are trimmed only by the row cap. |
| `DIVERSIFY_JUPITER_URL` / `DIVERSIFY_JUPITER_API_KEY` | `https://api.jup.ag/swap/v1`, no key | Jupiter API for Solana swaps. Without a key it is rate-limited. |
| `DIVERSIFY_COINGECKO_API_KEY` | unset | Optional key for the top-1000 market-cap sync. |
| `DIVERSIFY_UNISWAP_API_KEY` / `DIVERSIFY_KYBER_API_KEY` | unset | Optional keys for quotes on Ethereum and BNB Chain; buying there is a switch in *Settings* ([docs/PROVIDERS.md](docs/PROVIDERS.md)). |
| `DIVERSIFY_RELAY_API_KEY` | unset | Transfers of USDT/USDC between a strategy's own chains. Optional until 2027-02-23, but slower without it from 2027-01-09. |
| `DIVERSIFY_PYTH_API_KEY` / `DIVERSIFY_PYTH_URL` | unset | A second reference price for tokenized stocks. |
| `DIVERSIFY_SEC_CONTACT` | unset | The contact SEC EDGAR asks for, sent to it as the User-Agent. Unset: companies' market caps are off ([docs/MARKET_DATA.md](docs/MARKET_DATA.md)). |
| `DIVERSIFY_VAULT_FACTORY_<CHAIN>` | unset | [Vault](#non-custodial-vaults-experimental) factory per EVM chain (`_ETHEREUM`, `_BSC`, `_SEPOLIA`, `_BSC_TESTNET`). Unaudited; testnets only. |
| `DIVERSIFY_LOG_LEVEL` | `info` | `trace` … `error`. |

Upgrading from 0.2: rename the former `ACCRUE_*` variables to `DIVERSIFY_*`, or the engine doesn't start; see [UPGRADING.md](UPGRADING.md).

## Safety model

<!-- diagram:live-trading -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/live-trading-dark.svg">
  <img alt="Live trading needs two switches: DIVERSIFY_ALLOW_LIVE=true on the server and yours in the panel, with your session and a typed phrase. With either one off everything is paper: quoted and simulated, nothing is signed. Both are looked at again right before every signature (off: not signed, the buy ends; emergency stop: not signed, it waits) and before a signed transaction is first sent (it is kept and not sent)." src="docs/media/live-trading.svg">
</picture>
<!-- /diagram -->

- **Paper by default.** Live trading needs `DIVERSIFY_ALLOW_LIVE=true` on the server **and** the owner turning it on in
  the panel; both are re-checked right before every signature and again before a signed transaction is first sent.
  Without the flag, a start-up switches the panel back to paper. The simulator chain and simulated deposits are always
  paper.
- **Keys.** scrypt-derived master key, AES-256-GCM per key bound to its wallet; decrypted only to sign. Never sent
  anywhere.
- **Funds only go where you allowed.** Direct deliveries and forwards go only to your address book (re-checked right
  before signing); withdrawals to the address book or your own wallets. Adding an address needs the master password;
  setting a strategy's destination and withdrawing are owner-only.
- **Limits.** Per strategy and global USD caps, gas reserve that is never spent, max price impact, slippage
  (`minOut` enforced on-chain), liquidity minimum, fee share, simulation before signing.
- **Kill switch** in the panel, the terminal (`diversify stop`; offline `pnpm cli kill`), MCP and Telegram.
- **Hardened container.** Read-only root filesystem, `no-new-privileges`, all capabilities dropped, data in a named
  volume, panel bound to loopback.
- **Token choice is yours.** The engine shows a token's analysis but does not block a purchase on it; you evaluate
  the contract. Only execution-quality guards stop a trade.

Threats, mitigations and known gaps: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md). Reporting vulnerabilities:
[SECURITY.md](SECURITY.md).

## Non-custodial vaults (experimental)

A strategy wallet on an EVM chain can be a vault contract that your own wallet owns. diversify then holds only an
operator key: it swaps inside the vault's on-chain policy through V3 pools, pays the gas and forwards to addresses you
allowed, but it cannot withdraw. The mode turns on for a chain when `DIVERSIFY_VAULT_FACTORY_<CHAIN>` points at a
deployed `DiversifyVaultFactory`. The contracts are unaudited and for testnets only; they live in
[diversify-vaults](https://github.com/hlibsuslov/diversify-vaults#readme).

<picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/hlibsuslov/diversify-vaults/v0.1.1/docs/media/how-it-works-dark.svg"><img alt="How a vault works. 1, your wallet is the owner and sets the rules. It calls 2, the factory, which creates 3, your vault: a minimal clone at an address known in advance, holding your funds and the on-chain policy. The service's operator key signs swaps that the vault sends to 4, a DEX, only through allowed pools and above a price floor; the bought tokens come back into the vault. The operator then forwards them to 5, you or an address you allowed. The owner can withdraw everything at any time, even when the vault is paused. The operator can trade and forward only inside the policy and cannot withdraw." src="https://raw.githubusercontent.com/hlibsuslov/diversify-vaults/v0.1.1/docs/media/how-it-works.svg"></picture>

## Terminal

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/cli-dark.gif">
  <img alt="The diversify command line on test data: the portfolio, turning a strategy on, a 60 USDC deposit buying LINK, TSLAx and XAUt step by step, and the setup for Codex" src="docs/media/cli.gif">
</picture>

`diversify` is the engine from a terminal: every MCP tool as a command, and after signing in everything the owner can do in the
panel. It is part of this repository and runs inside the engine's container, or with Node 24 and `pnpm install`, no build:

```bash
ln -s "$PWD/bin/diversify" ~/.local/bin/diversify   # once, in this folder; ~/.local/bin has to be on your PATH
source <(diversify completion bash)                 # Tab for commands, options and names (also zsh, fish)

diversify login                          # shows a code; confirm it in the panel with the master password
diversify                                # stays open: / for commands, a question before every change
diversify portfolio                      # what you hold
diversify run "Weekly mix" --wait        # buy now and follow it to the end
diversify watch                          # every buy and send, step by step, and why something waits
diversify stop --reason "strange buys"   # emergency stop, never asks
diversify help                           # the rest
```

- **Names, not ids.** A strategy, basket or wallet goes by its name.
- **A setup as a file.** `diversify export-setup`, edit it, `plan` shows the difference, `apply` makes it; repeating changes nothing.
- **For cron.** `diversify check` says by its exit code whether anything needs attention.
- **For scripts.** `--json`, `--pick`, `--dry-run`, `--yes`, `--wait` and fixed exit codes: 5 means accepted and still going,
  so nothing is sent twice.
- **Rights.** Signed in, the terminal is the owner for 12 hours, and so is every program under your user. Scripts and agents get
  an API key in `DIVERSIFY_API_KEY` instead; it keeps its scope. `diversify logout` ends the session.

Manual: [apps/mcp/README.md](apps/mcp/README.md#in-a-terminal-diversify), every command: [docs/CLI.md](docs/CLI.md). Design and exit codes:
[docs/design/cli.md](docs/design/cli.md). `pnpm cli` is another tool: maintenance of the data file on the server (backup, owner
reset, offline stop).

## AI agents

An agent works through the MCP server or, when it has a shell, through the same `diversify` command. Both use an API key from
*Settings → Agents & API keys*, and the server decides every call:

| Scope | Adds |
|---|---|
| `read` | overview, portfolio, tokens, placement, liquidity, quotes, previews, activity, errors |
| `control` | strategies on and off, emergency stop (only you resume), questions to you in Telegram |
| `admin` | baskets, strategies, settings, funding and running strategies, retries: within a daily limit for buying |
| `full` | sending or converting free money to your own wallets and address book: within a daily limit for sending |

Both limits are $500 by default, shared by all keys, and only you raise them. They don't cover what a strategy buys on its own
schedule after an `admin` or `full` key changed its basket or caps ([ADR 0009](docs/adr/0009-full-api-key-scope.md)): give those
scopes only to an agent you trust with the strategies' money. For every key the server refuses live
mode, moves between chains, new recipients, a strategy's destination, API keys and the vault.

**One key per agent, each with its own bounds.** A key can be held to chosen strategies (those it creates join them), to its own
daily limits under the shared ones and to an end date: in *Settings → Agents & API keys*, or `diversify create-api-key --name Bot
--scope admin --strategies '[]' --daily-buy-usd 50`. The agent reads its bounds with `get_permissions`
([ADR 0020](docs/adr/0020-bounds-of-one-key.md)).

**Connect one:** *Settings → Agents & API keys* asks where the AI runs, writes the lines to paste with your own address, and tells you when it is connected. It
works from another computer too: diversify on the server, the AI on your laptop. The same steps as text:
[docs/CONNECT_AI.md](docs/CONNECT_AI.md) ([на русском](docs/CONNECT_AI.ru.md)).

On the server itself:

```bash
# Shows a code. Approve it in the panel, and Claude Code has a key, the tools and the skill. Also claude-desktop, cursor, vscode, codex, gemini
diversify agent setup claude-code

# Only a key, for a script or an agent with a shell: the same code and approval
diversify connect

# Several agents or clients at once: one MCP server over HTTP, each with its own key
diversify mcp serve --http      # http://127.0.0.1:8788/mcp; with Docker: docker compose --profile mcp up -d
claude mcp add --transport http diversify http://127.0.0.1:8788/mcp --header "Authorization: Bearer <your key>"
```

**ChatGPT, Claude and other apps on the internet** run on their makers' computers and can't see your network. A separate door lets them in, through
Tailscale Funnel, your own domain or OpenAI's tunnel: only MCP, only keys made for it, each with an end and daily limits. Off until you start it:
[docs/HOSTED_APPS.md](docs/HOSTED_APPS.md).

A new strategy is created switched off. Every write of a key is in the log, names from outside are marked as data, and errors
carry a code and the next step. How it all fits together, in Russian: [docs/AI_AGENTS.ru.md](docs/AI_AGENTS.ru.md). Tools, other
clients and rules for agents: [apps/mcp/README.md](apps/mcp/README.md).

## Telegram

Optional, set up in *Settings*. The bot token is sealed with a key file in the data directory, outside the vault, so the bot
can tell you when the vault is locked and buying waits. The bot binds to one Telegram account through a one-time code from
the panel (valid 15 minutes, used once) and ignores everyone else.

It keeps the chat short:

- **One panel**, a message with a picture of the portfolio that every button edits: home, portfolio, activity, strategies (turn
  them on or off), deposit addresses, what needs you, AI agents, reports. Commands: `/status`, `/portfolio`, `/activity`,
  `/addresses`, `/strategies`, `/stop` (emergency stop), `/resume`. Changes to trading wait for a confirmation button.
- **One card a day** with every deposit, buy and transfer between chains, edited as they happen, without a sound.
- **An alert** only when something needs you. A newer one replaces it, and it closes itself once the cause is gone.
- **Questions from your AI agents** (MCP `ask_owner`), with buttons to answer.

## Compared with alternatives

Different tools for different needs; this is what each is built around.

| | Custody | Trigger | Assets | Venue |
|---|---|---|---|---|
| **diversify** | Self-hosted, your keys | Incoming deposit (or schedule) | Baskets: crypto and tokenized stocks | DEXes on Ethereum, BSC, Solana |
| Kraken bundles | Custodial, KYC account | Manual / recurring purchase | Preset crypto bundles | Exchange |
| Jupiter recurring (DCA), Titan | Your wallet | Time schedule | One pair per order | Solana |
| Mean Finance | Your wallet | Time schedule | One pair per position | EVM chains |
| SymBot, OctoBot, Freqtrade | Self-hosted or hosted bot | Signals, schedules, strategies | Pairs on an exchange | Centralized exchanges via API keys |

## Project layout

```
apps/
  server/
    src/api       Fastify routes, wallet sign-in, API-key scopes
    src/engine    deposit monitor, planner, scheduler, executor, prices, delivery
    src/chains    drivers: evm (Uniswap, PancakeSwap), solana (Jupiter), mock (simulator)
    src/vault     encrypted keys (scrypt + AES-256-GCM)
    src/db        SQLite store (node:sqlite)
    src/tokens    token catalog, token lists, market data
    src/notify    Telegram bot
    test/         vitest suites
  web/            React panel (Vite)
  mcp/            MCP server for AI agents and the `diversify` command (src/cli)
packages/shared   zod API contracts shared by server, panel and MCP
docs/             architecture, threat model, chains, direct delivery, basket changes, recovery, releasing
scripts/          vault ABI sync, README diagrams (scripts/diagrams, `pnpm diagrams`), screenshot framing
```

The experimental non-custodial vault contracts (unaudited) live in
[hlibsuslov/diversify-vaults](https://github.com/hlibsuslov/diversify-vaults); the server pins their ABI from a release
(`pnpm sync:vault-abi <tag>`).

## Roadmap

- More chains: Base, Arbitrum, Polygon (EVM configs); TON, Sui, Tron (new drivers). See [docs/CHAINS.md](docs/CHAINS.md).
- A short, readable install script; Umbrel and Start9 packages.
- Strategy templates and new strategy types: value averaging, buy the dip, take profit into stablecoins.
- Non-custodial vault mode with a hardware wallet as owner, after an external audit.
- Hardening from the [threat model](docs/THREAT_MODEL.md): a delay and a notification for address-book changes,
  per-key ceilings for API keys, private transaction submission on Ethereum.
- More languages for the panel.

## Contributing, security and disclaimer

- **Contributing:** see [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Adding a
  chain or DEX: [docs/CHAINS.md](docs/CHAINS.md).
- **Vulnerabilities:** private report as described in [SECURITY.md](SECURITY.md). Do not open a public issue.
- **Disclaimer:** not financial advice; no warranty; you are responsible for what you buy and for the law in your
  country: [DISCLAIMER.md](DISCLAIMER.md).

## License

Code: [MIT](LICENSE). The hlixli name, logo and animation, and the diversify mascot are © their owner and are not covered by the MIT license.

The terminal recording is made by `node scripts/cli-demo/record.mjs` from test data. README images are taken from the mock panel by `node apps/web/scripts/capture-screens.mjs`.
