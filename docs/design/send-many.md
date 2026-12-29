# Sending many assets at once (design and contract)

Status: contract final 2026-12-29, engine work on `feat/send-many-backend`. Decision: ADR 0035 (proposed). The panel works from "Contract" and
"What the panel shows". Schemas: `packages/shared/src/send-group.ts`.

## Findings

Today the panel posts one `POST /api/withdraw` per asset, one after another, and the engine sends one transaction per wallet at a time, each
waiting for the one before to be confirmed. Measured by the real engine and drivers on a simulated clock against a fake chain
(`apps/server/test/send-world.ts`): 60 ms per RPC answer, Solana confirms in 2.6 to 4.2 s, BNB Smart Chain blocks 0.45 s, Ethereum 12 s. The coin is
one of the transactions from 5 tokens on.

| tokens | Solana | BNB Smart Chain | Ethereum | requests to the node (Solana / BSC / Ethereum) |
|---|---|---|---|---|
| 1 | 3.6 s | 0.5 s | 12 s | 24 / 13 / 34 |
| 5 + coin | 19 s | 5.0 s | 72 s | 129 / 110 / 242 |
| 20 + coin | 66 s | 15 s | 252 s | 454 / 692 / 1,160 |

- **One transaction at a time** is nearly all of it: 21 confirmations in a row. Preparing and signing one takes 0.3 to 0.4 s.
- **The posts themselves** take 10 s for 21 assets: each reads the wallet's whole balance again. With a new address or strategies' money each also
  runs the password's scrypt (about 0.25 s on a desktop, more on a Pi). Past 30 a minute the server answers 429 and the panel stops: 60 assets can't be sent.
- **The coin** looks every 10 s whether the others are over. **Older buys** of the wallet, queued before the send, go first.
- On real public nodes it is slower still: the 454 requests run into their limits (docs/design/buy-speed.md).

## Research (read 2026-12-29)

- Solana, legacy and v0: 1,232 bytes a transaction, 1.4M compute units, 64 instructions with the inner ones, a blockhash lives 150 blocks
  (solana.com/docs, constants reference). A transfer that opens the recipient's account is about 123 bytes here: 6 fit and are proven (ADR 0015).
  Lookup tables would save little (each asset has its own three accounts) and must be created first. The v1 format (4,096 bytes, 64 addresses, no lookup
  tables, SIMD-0385) is live since 2026-09-15 and would take about 18; not every node and explorer reads it yet, so it is a later step, not this one.
- Token-2022: the transfer fee is set in the mint and withheld from what arrives; a hook calls the issuer's program and needs extra accounts; a
  frozen account refuses every transfer (solana.com/docs/tokens/extensions). All three can be read before sending.
- EVM: a node takes consecutive nonces without waiting and holds back what comes after a gap; geth guarantees 16 executable places per account and 64
  behind a gap (`legacypool.go`, `DefaultConfig`). An EIP-7702 account gets one place (EIP-7702, "Transaction propagation") and gives a contract
  control of the wallet; a batch contract needs an approval per token. Neither is worth it for plain transfers.

## Design

1. One request for the group: one password check, one read of the balances, one write that queues every asset. Refused assets are listed, the rest go.
2. **Solana**: up to 6 tokens a transaction, up to 4 transactions in flight. **EVM**: one transaction per asset on consecutive nonces, up to 16 in flight,
   sent without waiting for each other. A nonce is given only after the one before it is stored and marked as sent.
3. The coin goes last: on EVM right behind the tokens (the nonces keep the order), on Solana when they are over.
4. Nothing else changes: an asset is an execution, stored before it is sent, sent again as the same bytes, replaced only with the proof that it never
   landed. A shared transaction that fails moved nothing; its assets are then sent one by one. Buys, bridges and top-ups of the wallet wait for the group.

After (same measurement): to be filled in with the engine work.

## Contract

The owner's session only (no API key), like `/api/withdraw`, which keeps working; so does `GET /api/withdrawals/:groupId` for the same `groupId`.

| | |
|---|---|
| `POST /api/withdraw/group/estimate` | `{ walletId, to, items: [{ asset, amount }] }` → `SendGroupEstimate`. Moves nothing. `amount` is base units or `"max"` |
| `POST /api/withdraw/group` | the same plus `confirm: true`, `groupId` (made by the panel, one per send) and, when needed, `confirmNewAddress` / `spendCommitted` → `SendGroup` |
| `GET /api/withdraw/group/:groupId` | `SendGroup` |
| `POST /api/executions/:id/retry` | as today, for an asset with `canRetry` |
| stream `{ type: "send_group", group }` | the same `SendGroup` whenever something of it changed, at most four times a second |

The same `groupId` again (a second click, a lost answer) returns the group and sends nothing new; with other contents it is 409 `group_differs`. If
every asset is refused nothing is created: 409 with the first refusal's code. A wrong password is 403 `bad_password`, an address without
`confirmNewAddress` 400 `not_in_address_book`.

Estimate (`refusal` or null per item; the same codes come back in the group):

```json
{ "walletId": "w1", "chain": "solana", "to": "9xQe…", "mode": "live", "newAddress": false, "ready": 1,
  "items": [
    { "asset": "XsDo…", "symbol": "NVDAx", "decimals": 8, "amount": "1200000", "amountUsd": 2.1, "receives": "1194000", "free": "1200000", "committed": "0",
      "refusal": null, "warnings": [{ "code": "transfer_fee", "message": "The token keeps 0.5% of every transfer" }] },
    { "asset": "EPjF…", "symbol": "USDC", "decimals": 6, "amount": "50000000", "amountUsd": 50, "receives": "50000000", "free": "20000000", "committed": "30000000",
      "refusal": { "code": "committed_funds", "message": "Only 20 USDC is free; the rest is credited to strategies", "passwordHelps": true }, "warnings": [] }],
  "fee": { "symbol": "SOL", "decimals": 9, "expected": "2044480", "expectedUsd": 0.31, "reserved": "2045280", "rent": "2039280", "accountsToOpen": 1 },
  "transactions": 1, "seconds": 4, "coinLeft": "97955520" }
```

`SendGroup.state`, one example each (items shortened to what differs):

```json
{ "groupId": "g-7f3a…", "walletId": "w1", "chain": "bsc", "to": "0xc01d…", "mode": "live", "state": "sending",
  "counts": { "total": 4, "waiting": 1, "preparing": 0, "sent": 1, "confirmed": 1, "failed": 0, "unknown": 0, "refused": 1 },
  "items": [
    { "asset": "0xb0…", "symbol": "CAKE", "decimals": 18, "amount": "5000", "received": "5000", "state": "confirmed", "hash": "0xaa…",
      "explorerUrl": "https://bscscan.com/tx/0xaa…", "error": null, "refusal": null, "executionId": "e1", "canRetry": false },
    { "asset": "0xb1…", "state": "sent", "hash": "0xbb…" }, { "asset": "native", "state": "waiting", "hash": null },
    { "asset": "0xb2…", "state": "refused", "refusal": "nothing_to_send", "error": "Nothing of it is free", "executionId": null }],
  "transactions": [{ "hash": "0xaa…", "explorerUrl": "…", "state": "confirmed", "assets": ["0xb0…"], "sentAt": "2026-12-29T10:00:01Z" }],
  "feePaid": "2300000000000", "feePaidUsd": 0.001, "startedAt": "2026-12-29T10:00:00Z", "finishedAt": null }
{ "state": "done", "counts": { "total": 4, "confirmed": 4 }, "finishedAt": "2026-12-29T10:00:03Z" }
{ "state": "partial", "counts": { "total": 4, "confirmed": 3, "failed": 1 }, "items": [{ "state": "failed", "error": "On-chain failure (transfer): …", "canRetry": true }] }
{ "state": "failed", "counts": { "total": 2, "failed": 1, "unknown": 1 }, "items": [{ "state": "unknown", "error": "…no node can prove that it never landed", "canRetry": false }] }
```

## What the panel shows

- **Choosing and review**: call the estimate when the recipient and the assets are known (and again on change, debounced). Show the total fee, the number of
  transactions, about how long, and `coinLeft`. A refused asset stays in the list with its `message`; the button counts `ready` only.
- **Password**: once, when `newAddress`, or when the owner accepts a refusal with `passwordHelps`. Never per asset.
- **After Send**: the response is already the first status. Follow the stream event for the `groupId`; ask `GET` every 2 s only while the stream is down. One bar
  from `counts` (`confirmed` of `total` − `refused`), one row per asset, one link per transaction (Solana: several assets share it).
- **Closing the window** stops nothing. `partial` or `failed`: name the assets, offer Retry where `canRetry`. `unknown`: say that the engine keeps looking;
  never offer to send it again.
