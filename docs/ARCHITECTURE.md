# Architecture

## Goals, in priority order
1. Never lose or double-spend funds: correctness over speed.
2. Keys never leave the process unencrypted, and never leave the machine.
3. Survive restarts at any instruction without manual repair.
4. React to deposits within seconds; stay cheap on RPC usage.

## Components

```
               ┌──────────────── apps/server ────────────────┐
 web (React) ─►│ Fastify API ─ auth (wallet sign-in, API keys)│
 mcp (stdio) ─►│     │                                        │
               │     ├─ DepositMonitor ─┐                     │
               │     ├─ Executor ───────┼─► ChainRegistry ─► EvmDriver (viem: Uniswap/Pancake V2+V3)
               │     ├─ TokenCatalog    │                  ─► SolanaDriver (@solana/kit + Jupiter API)
               │     ├─ PriceService    │                  ─► MockDriver (simulator)
               │     └─ Vault (scrypt + AES-256-GCM)        │
               │  Store (node:sqlite, WAL)                   │
               └─────────────────────────────────────────────┘
```

`packages/shared` holds every API contract as a zod schema; the server validates with them, the panel and
the MCP server type against them.

## Chain drivers
`ChainDriver` (`apps/server/src/chains/types.ts`) is the only place that knows about RPCs, DEXes and
transaction formats. The engine works with opaque cursors, `SwapQuote`, `PreparedTx`, `SignedTx`, `TxStatus`.
Adding a chain = implementing this interface and registering it.

Drivers must:
- return deterministic deposit ids (tx hash + log index) for the same scan range;
- exclude transfers initiated by the wallet itself (our own swap outputs are not deposits);
- return the hash from `sign()` before broadcast, accept re-broadcasts, and report `expired` only when a
  transaction can provably never land (EVM nonce consumed by another tx, Solana blockhash expired).

## Data flow and guarantees

| Step | Persisted state | Guarantee |
|---|---|---|
| Scan | deposits + planned executions + cursor, one transaction | no deposit lost or planned twice |
| Plan | `executions` UNIQUE(deposit_id, strategy_id, kind) | idempotent across rescans/restarts |
| Quote / limits / risk / simulate | status `quoted` → `simulated` | on restart reset to `pending` (nothing signed yet) |
| Sign | raw tx stored, status `signed` | recovery point: re-broadcast, never re-sign |
| Broadcast | `submitted` | re-broadcast while pending; `expired` → safe retry from scratch |
| Confirm | `confirmed`, fee, actual output | forward child created once (UNIQUE(parent_id, kind)) |

One execution at a time per wallet keeps EVM nonces ordered; different wallets and chains run in parallel.

## Modes
- `paper` (default): real quotes and, where balances exist, real simulations; nothing signed.
- `live`: requires `DIVERSIFY_ALLOW_LIVE=true` **and** the panel switch with a confirmation phrase; the executor
  re-checks both right before signing. Simulated deposits are always paper.
- Simulator chain: full pipeline including signing against in-memory pools; never real funds.

## Safety checks before a buy
gas reserve → balance clamp → USD limits (min deposit, min/max trade, daily caps, global caps) → DEX quote →
price impact limit (over the limit: back to the pot, retried later) → liquidity minimum → transaction simulation → sign.

Token risk is not a gate: contract flags (freeze authority, permanent delegate, proxy, …) are stored and shown
as notes, and the panel links every token to checkers (explorer, RugCheck/GoPlus/TokenSniffer, a prefilled
ChatGPT review). Deciding whether a contract is acceptable is the owner's call.

## Security model
- Threat: someone on the network reaching the panel → loopback bind, wallet sign-in, SameSite=Strict cookie,
  origin check, rate-limited auth, narrow API-key scopes.
- Threat: database copied → keys are useless without the master password (scrypt N=2^17).
- Threat: third-party data poisoning (token lists, market data) → used for display and USD limits only;
  amounts and minimum outputs always come from on-chain quotes; the DEX router addresses are pinned in code.
- Not covered: a compromised host OS (it can read the unlocked key from memory). Keep the server minimal.
