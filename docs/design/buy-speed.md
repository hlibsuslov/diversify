# Buy speed: the next step (design, awaits the owner)

Status: proposal, 2026-12-18. Nothing here is built. Issue #61, part B. Part A (the panel shows how a running batch goes) is in
the same PR.

## Problem, in numbers

A Solana basket of 20 tokens, one $10 deposit, on the Pi with public RPC and no Jupiter key:

| | time for the batch | per token (buy + forward) | source |
|---|---|---|---|
| before `perf/solana-throughput` | 45 min | ~135 s | production log, HANDOFF 2026-12-18 21:05 |
| after (resend every 1.5 s, no idle tick between steps) | ~9.5 min | ~28 s | production, task note 2026-12-18 |
| expected from the step costs below | ~4 min | ~12 s | estimate, HANDOFF 2026-12-18 21:05 |

Where a token's time goes, from the code (not measured per step yet):

- **Quotes.** Jupiter without a key: one request per 2.1 s (`KEYLESS_MIN_INTERVAL_MS`, `chains/solana/jupiter.ts`); with the
  free key, one per 1.1 s. A buy needs a quote and a swap build: ~4.2 s keyless, ~2.2 s keyed. Floor for 20 buys: 84 s / 44 s.
- **Confirmation.** Simulation plus inclusion of a signed transaction: a few seconds on a healthy RPC; public endpoints
  rate-limit (HTTP 429) and the pool then backs off (`RpcPool`).
- **Forward.** A strategy that forwards to a destination sends each token in its own transaction after the buy: ~4 s each.
- **One step per wallet.** The executor runs one transaction per wallet at a time (`executor.tick`, `busy`, `held`): legs never
  overlap.

The gap between ~12 s expected and ~28 s seen is not explained yet. One known part: a sent transaction is polled at the normal
executor tick (~1.5 s), not the 50 ms "hurry" that follows a finished step, so each confirmation costs up to a tick more than the
chain needs. The progress line of part A now shows what a batch waits for
(confirming, rate limit, retry), which is the first thing to read on the next real batch.

## Options

### 0. Measure first (no money path touched)

Log per execution the time of each phase (quote, build, simulate, signed, confirmed) as one `executor.timing` event, and sum them
per batch in the trace. A day of production batches shows which of the options below is worth its risk. Cost: small, read-only.

### 1. Own Solana RPC and Jupiter key (Settings › Connections)

Both already exist: `DIVERSIFY_RPC_SOLANA` / the RPC editor, and the Jupiter key item (`settings.connections.items.jupiter`). What
is missing is the reason to set them. Proposed hint, one line each:

- RPC: "Public Solana nodes limit requests: batches wait. Your own endpoint (Helius, QuickNode, Triton…) is faster."
- Jupiter: "Without a key Solana quotes are limited to one per 2 s; with a free key, about one per second."

And a nudge where the wait shows: when a batch's progress says `rate_limit` on Solana, the line links to Settings › Connections.

Gain: removes the 429 waits (unknown share of the 16 s gap) and halves quote time (−2 s per token). Risk to money: none; the
key is the owner's secret and stays in the vault/env as today. Effort: copy and one link.

### 2. Several forwards in one transaction

Forwards of one batch to the same destination packed into one transaction: about 6 token transfers with account creation fit
in Solana's 1,232-byte limit (HANDOFF 2026-12-18 21:05). Gain: ~4 s per token on forwarding strategies (−1 to −1.5 min on 20
tokens). The strategies with direct delivery (`direct_or_forward`, `direct_or_defer`) already skip the forward entirely.

Money invariants at stake:
- *A signed transaction is stored before it is sent and re-sent, never re-signed* (AGENTS.md, Money 1). Today one transaction is
  one `executions` row (`parent_id, kind` unique, own `tx_hash`, fee, cancel, trace). N rows sharing one transaction need a shared
  transaction record, claiming and releasing the companion rows atomically, the signature written for all of them in one write,
  the fee split, and a partial failure (one recipient account refused) resolved per row.
- Each transfer is still checked field by field (own recipient, exact amount) before the one signature.

### 3. Several buys in one transaction

Two Jupiter swaps rarely fit in one 1,232-byte transaction even with lookup tables (one route alone often takes most of it);
bundles (e.g. Jito) add a tip and a third party that sees the transactions first. Gain is the confirmation wait of the extra
legs, not the quotes. Risk: a provider's transaction must be checked field by field (Money 4) — merging instructions from several
quotes makes that check harder. Not recommended now.

### 4. Bounded parallel buys from one wallet

Two or three legs at once on the same Solana wallet (Solana has no nonce ordering). Gain: at most ~2× while Jupiter keyless is
the floor (both legs wait on the same 2.1 s quote slot); more with a key.

Money invariants at stake:
- `clampToBalance` reads the balance before a parallel leg spent it: two legs could each size against the same money. Needs a
  per-wallet reservation of the input asset (like the daily-cap `reserved` map) before any quote.
- Buys paid in SOL share one wrapped-SOL account between transactions: parallel legs from SOL must stay serial.
- The "one step per wallet" rule also guards bridges and forwards (`busy`, `exclusive`, `held`, `inFlight`); parallelism must
  stay limited to auto buys of one batch, paid in a token, with nothing else in flight on the wallet.
- `held` (executor.tick) also guards re-sending and expiry tracking: while a transaction a node may hold is unsettled, nothing else
  of the wallet starts, so a re-send of the same bytes and the "expired" checks never race another signature from the wallet.
  Parallel legs need that guarantee per leg instead of per wallet.
- EVM wallets keep one step at a time (nonces).

## Recommendation

1. Option 0 (measure), then option 1 (hints and the link from a rate-limited batch). No money path touched; do now.
2. Option 2 (forwards in one transaction) after a measured day shows forwards are a real share, with its own design of the shared
   transaction record and a security review before merge.
3. Option 4 only if 1 and 2 leave batches slow, limited to 2 legs paid in a token, behind a setting that is off by default.
4. Option 3: no.

Questions for the owner are in `docs/tasks/QUESTIONS.md` (2026-12-18, buy speed).
