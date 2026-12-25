# Security policy

diversify signs real transactions with keys stored on your own server. We take every report seriously.

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub's private vulnerability reporting: [Report a vulnerability](https://github.com/hlibsuslov/diversify/security/advisories/new) (Security tab of the repository). Only the maintainer sees the report.

Please include what you found, how to reproduce it, and what an attacker gains. A proof of concept on a testnet or the built-in simulator is ideal; never test against funds that are not yours.

We aim to acknowledge within 72 hours and to ship a fix for critical issues within 14 days. We credit reporters in the release notes unless you ask us not to.

## In scope

- Key storage: the vault (scrypt + AES-256-GCM), recovery phrase handling, backups.
- Authentication: wallet sign-in, sessions, API keys and their scopes, owner-only actions.
- Moving funds: the executor, address-book enforcement, transfers, limits, the live-trading gates.
- Token safety checks that could be bypassed into a harmful trade.
- The MCP server and Telegram bot acting beyond what the owner allowed.
- How the server uses the vault contracts (vault mode in `apps/server`). The contracts themselves (experimental,
  unaudited, not deployed on mainnet) are in [diversify-vaults](https://github.com/hlibsuslov/diversify-vaults): report contract issues
  [there](https://github.com/hlibsuslov/diversify-vaults/security/advisories/new).

## Out of scope

- Losses from your own strategy choices, market moves, slippage you configured, or tokens you chose to buy.
- Third-party services (RPC providers, Jupiter, DEXes, xStocks/Ondo/Binance's bStocks/Backpack Securities).
- Running the panel exposed to the internet against the documentation (it is meant for localhost or a private network such as Tailscale/WireGuard).

## Hardening checklist for operators

- Keep the panel on `127.0.0.1` or a private network; never publish the port.
- Use a strong master password; back up the recovery phrase offline.
- Leave `DIVERSIFY_ALLOW_LIVE=false` until you have tested in paper mode, then set per-trade and daily limits.
- Use your own RPC keys; keep the server and images updated.
