# Adding a chain

## The core is a workspace for agents

The engine is built as a bounded workspace that a person, or an AI agent acting for them, can operate in:

- **Strategies** say what to do with money that arrives: which deposits feed a pot, which basket it buys, when it
  spends, where the result goes.
- **Safety rails** bound what any operator can do: USD caps, gas reserve, price-impact and slippage limits,
  simulation before signing, the address-book allowlist, the live-trading gates and the kill switch.
- **Chain drivers** are the only code that knows about RPCs, DEXes and transaction formats.

An agent connected through MCP (`apps/mcp`) with an API key can read everything and configure strategies, but it
works inside the owner's limits: it cannot switch to live mode, withdraw, edit the address book or touch keys
(see [THREAT_MODEL.md](THREAT_MODEL.md)). A new chain driver extends this workspace. It must not widen it: every
guarantee below exists so that the engine's rails keep holding on the new chain.

## The contract: `ChainDriver`

Source: `apps/server/src/chains/types.ts`. One implementation per chain family (`EvmDriver`, `SolanaDriver`,
`MockDriver`). The engine (`engine/monitor.ts`, `engine/scheduler.ts`, `engine/executor.ts`) only ever sees opaque
cursors, `SwapQuote`, `PreparedTx`, `SignedTx` and `TxStatus`.

Conventions for every method:

- Amounts are `bigint` base units. An asset id is `"native"` or the token's contract/mint address, in the form
  `normalizeAsset()` (`packages/shared/src/chains.ts`) produces: lowercase for EVM, as-is for case-sensitive
  encodings such as base58.
- Network methods may throw. A throw means "transient, retry": the executor backs off and retries up to 5 attempts;
  the monitor logs and scans again next tick. Do not turn RPC failures into `ok: false` or `failed` results.
- Secrets arrive per call as `SecretKey` bytes. Never log them, store them, put them in an error message or send
  them anywhere except as a signature inside a signed transaction.

### Heights and finality

| Method | Must guarantee |
|---|---|
| `getSafeHeight()` | The highest height the engine may treat as final. Deposits are only scanned up to it. EVM: `head - confirmations`, floored at 0. Solana: the slot at the configured commitment (`finalized` when confirmations > 1, else `confirmed`). A chain with reorgs deeper than its confirmations will produce deposits that later vanish; pick `defaultConfirmations` from the chain's real reorg depth. |
| `getHead()` | Raw chain head, for status display only. Never used for deposit decisions. |

Heights are `bigint` and must be monotonic for a given chain. The simulator uses Unix milliseconds so cursors stay
valid across restarts.

### Deposit scanning

```ts
scanDeposits(wallet, fromCursor, toHeight, opts?): Promise<{ deposits, cursor }>
```

- **Range.** Returns incoming transfers to `wallet` in `(fromCursor, toHeight]`.
- **First run.** `fromCursor === null` means no history: start at `toHeight` and return no past deposits. (The
  simulator replays from 0 on purpose, because injected deposits must not be lost.)
- **Cursor.** Opaque string, owned by the driver. It may encode a height (EVM: last fully covered block) or richer
  state (Solana: `{ v: 1, height, sigs }`, the newest scanned signature per watched address, see
  `solana/cursor.ts`). Version the format and reject a cursor you cannot parse.
- **Partial progress.** A driver may cover only a slice of the range per call (EVM caps `eth_getLogs` spans and the
  number of blocks read for native transfers). It must then return the cursor of the last position fully covered;
  the monitor calls again on the next tick.
- **Persistence.** The monitor stores the deposits, credits the strategies' pots and saves the new cursor in one
  SQLite transaction (`monitor.ts`, `scanWallet`). The cursor is never saved without its deposits.
- **Determinism and idempotency.** The same range must always yield the same deposit ids: `txHash` plus `logIndex`
  (EVM: log index for tokens, `-1` for native; Solana: index of the balance entry). The store dedupes on them and
  the planner's `UNIQUE (deposit, strategy)` credit makes re-scanning harmless. Ids that change between calls
  produce double buys.
- **Own transactions are never deposits.** Skip a transfer whose transaction was sent by `wallet` itself or by an
  address in `opts.ignoreSenders` (vault mode passes the operator), and native transfers from those senders.
  Counting a swap's output as a deposit starts a buy loop.
- **Failed transactions** produce no deposits.
- `timestamp` (block time, ms) is optional but used by the max-deposit-age guard; return it when it is cheap.
- `setWatchedTokens?(assets)` is a hint with the strategies' trigger tokens. Implement it if the chain's RPCs cannot
  list every incoming token transfer (public EVM RPCs that reject unfiltered `eth_getLogs`).

### Balances and token data

| Method | Must guarantee |
|---|---|
| `getBalance(wallet, asset)` | Spendable balance in base units at a committed level. Throw on RPC failure; never return `0n` for "could not read", because the executor treats a zero balance as a real fact. |
| `getTokenMeta(asset)` | `symbol`, `name`, `decimals` read from the chain (or a trusted list). Decimals must be exact: every USD limit depends on them. Strip control characters from names; they reach the UI, Telegram and AI agents. |
| `analyzeToken(asset)` | `RiskFlag[]` (`info`/`warn`/`danger`) for the owner to read: proxy/upgradeable, owner functions, freeze or mint authority, permanent delegate, missing route back. Informational. By the owner's decision token risk does not gate purchases (see [THREAT_MODEL.md](THREAT_MODEL.md)); be precise and say what the check does not cover rather than guessing. |

### Trading: quote, build, simulate, sign, broadcast, track

```
quote ──► buildSwap / buildTransfer ──► simulate ──► sign ──► (persist raw tx) ──► broadcast ──► getTxStatus
                                                       ▲                                   │
                                                       └──── expired: start over ◄─────────┘
```

| Method | Must guarantee |
|---|---|
| `quote(req)` | Best route across `req.dexes` (or the chain's defaults) without a secret key. `expectedOut` from an on-chain or aggregator quote, `minOut = expectedOut * (10000 - slippageBps) / 10000`, `priceImpactBps` (vs a small reference trade or the aggregator's figure; `null` if unknown), `liquidityUsd` if known, `quotedAt = Date.now()`. `payload` is JSON-serialisable and carries whatever `buildSwap` needs. Zero output means no route. |
| `buildSwap(quote, wallet, recipient, opts?)` | Unsigned transactions in execution order, including approvals (EVM approves the exact `amountIn`, resetting a stale non-zero allowance first). Mark a transaction that can only succeed after the previous one with `dependsOnPrevious`. Refuse stale quotes (EVM 60 s, Solana 30 s) and quotes whose payload does not match the quote fields. `minOut` must be enforced on-chain by the transaction itself. `assetOut === "native"` is a gas top-up: unwrap the wrapped coin. If the DEX cannot deliver to `recipient`, refuse rather than silently deliver elsewhere. |
| `buildTransfer(wallet, asset, to, amount)` | A plain transfer. Destination checks (address book, own wallets) are the engine's job, done before this call. |
| `listTokenAccounts?(wallet)`, `buildCloseAccounts?(wallet, accounts)`, `estimateCloseAccountsFee?(count, level)`, `closeAccountsPerTx?` | Solana only. List every token account of the wallet under both token programs, with what decides whether it can be closed (`block`: balance, withheld fees, a close authority other than the owner, an extension that may block it). Build CloseAccount transactions (rent to the wallet itself, the wallet the only authority), as few as fit, refusing an account that is not the wallet's own or has a `block`. `sign` and `simulate` check the transaction again: nothing but those instructions, naming exactly the approved accounts. |
| `simulate(tx, wallet)` | Dry run against current state (`eth_call` + `estimateGas`, `simulateTransaction`). A revert is `{ ok: false, error }` with a readable reason; an RPC failure is a throw. Return `fee` and, when the chain can tell, `amountOut`. `tx.from`, when set, is the signer (vault mode: the operator). |
| `sign(tx, key, opts?)` | Sign locally, no network side effects other than reads (nonce, gas, fees). Return `hash` and `raw` before anything is sent: the executor persists them, and after a crash it re-broadcasts the same bytes instead of signing again. `validity` carries what proves expiry later (EVM nonce, Solana `lastValidBlockHeight`). Refuse a key that does not match `tx.from`. Refuse to sign a transaction that would revert. |
| `broadcast(signed)` | Send the raw transaction. Re-broadcasting a known transaction must not throw ("already known", or nonce used by this very transaction). |
| `getTxStatus(signed, watch?)` | `pending`, `confirmed` (fee, height, and with `watch` the amount of `watch.asset` that `watch.owner` received, from logs or pre/post balances), `failed` (landed and reverted; fee if known), or `expired`. `expired` only when the transaction can provably never land: EVM nonce consumed by another transaction, Solana blockhash past its last valid height (with a safety margin for lagging nodes). A wrong `expired` makes the engine build a new transaction while the old one may still land: a double spend. |

The executor's state machine around these calls (`engine/executor.ts`): `pending → quoted → simulated → signed →
submitted → confirmed | failed | skipped`. `quoted`/`simulated` reset to `pending` on restart (nothing was signed);
`signed`/`submitted` are tracked and re-broadcast, never re-signed. One execution at a time per wallet keeps nonces
ordered. Multi-transaction steps (approve, then swap) are signed one at a time: the next one is simulated and signed
only after the previous one confirmed.

### Fees

```ts
type FeeLevel = "economy" | "standard" | "fast";
estimateSwapFee(level): Promise<bigint>   // native base units for one typical swap
```

- `economy`: the lowest fee that still lands within about a minute on this chain (EVM: minimal priority tip; BSC:
  the network's minimum gas price; Solana: low priority fee). `standard`: typical. `fast`: next block.
- `estimateSwapFee` must be monotonic (`economy <= standard <= fast`) and cheap (cache briefly). The scheduler uses
  it to hold small deposits in the pot until the fee is a sane share of the trade (`maxFeePct`), and the UI uses it
  for "gas runway".
- `sign` must read fresh fee data, not a cached estimate.
- Include every fee component the user pays: L1 data fees on rollups, rent or storage deposits, energy.

### Keys and addresses

| Method | Must guarantee |
|---|---|
| `isValidAddress(address)` | Strict format check, including checksums where the chain has them. |
| `addressFromSecret(key)` | Derive the public address; throw on a wrong key length. |
| `generateKey()` | Fresh random key from a CSPRNG. |
| `parseSecret(input)` | Accept the formats users paste (hex, base58, JSON byte array); throw without echoing the input. |

HD derivation from the owner's recovery phrase lives in `apps/server/src/vault/hd.ts` (EVM `m/44'/60'/0'/0/{i}`,
Solana `m/44'/501'/{i}'/0'`). A new family needs its standard wallet path there, so the same phrase restores the
same addresses in the user's usual wallet.

### Optional: non-custodial vault

`readonly vault?: VaultSupport` is present when the chain supports the vault contract mode
([`DiversifyVault.sol`](https://github.com/hlibsuslov/diversify-vaults/blob/v0.1.0/src/DiversifyVault.sol) in diversify-vaults, experimental and unaudited). Funds sit in the user's contract, the server signs
only as operator, and owner actions are returned unsigned for the user's browser wallet. A new chain does not need
it.

## How a chain is wired

1. **Shared metadata** `packages/shared/src/chains.ts`: add the key to `ChainKey`, a new family to `ChainKind`, new
   DEX ids to `DexId`, and a `CHAINS` entry (name, `evmChainId`, native symbol and decimals, testnet flag, DEXes,
   explorer URL templates, `defaultConfirmations`, `defaultGasReserve`). Check `normalizeAsset` for the chain's
   address case rules. The API, panel and MCP server type against this package.
2. **Config** `apps/server/src/config.ts`: `DEFAULT_RPC` entry (public endpoint, monitoring only),
   `DIVERSIFY_RPC_<CHAIN>` env var and the `rpc` map; `DIVERSIFY_VAULT_FACTORY_<CHAIN>` only if the vault mode applies.
   Document the variables in `.env.example`. Users enable the chain with `DIVERSIFY_CHAINS`.
3. **Registry** `apps/server/src/chains/registry.ts`: `create()` builds drivers lazily (no RPC traffic for chains
   without wallets) and passes confirmations from settings. A new family needs a branch here.
4. **EVM chains** need no new driver: add the key to `EvmChainKey` and an `EVM_CHAIN_CONFIG` entry in
   `chains/evm/dexes.ts` (chain id, `FeeModel`, wrapped native, stablecoin hubs, DEX routers/quoters/factories with
   enabled fee tiers), and the viem chain in `chains/evm/client.ts`. Every address must be checked against the
   official source and on-chain as the comment at the top of `dexes.ts` requires. Router addresses are pinned in
   code on purpose: they move real money.
5. **Market data and pricing**: `engine/prices.ts` (`WRAPPED_NATIVE`, `STABLECOINS`),
   `tokens/providers/dexscreener.ts`, `tokens/providers/coingecko.ts` (`CHAIN_BY_PLATFORM`),
   `tokens/providers/tokenLists.ts`, `tokens/icons.ts`, and `api/routes-vaults.ts` (`WRAPPED`) for vault chains.
6. **Panel** `apps/web`: `components/common/chain-icon.tsx`, `lib/chains.ts`, `dev/mock-data.ts`.
7. Search for family branches the compiler will not catch: `kind === "evm"`, `kind === "solana"`,
   `chain === "bsc"`.

## The simulator as the reference

`apps/server/src/chains/mock/driver.ts` (chain `mock`, "Simulator" in the panel) implements the whole contract in
about 230 lines with constant-product pools, so it is the shortest readable example of every guarantee:

- heights are Unix ms, strictly increasing on each write;
- `scanDeposits` filters by `(from, to]` and returns `toHeight` as the cursor;
- `quote` computes impact against a 1/1000 reference trade and `minOut` from slippage;
- `buildSwap` returns `approve` + `swap` with `dependsOnPrevious` for token inputs;
- `simulate` reports gas shortfall, balance shortfall, honeypot revert (`mRUG`) and `minOut` violations as
  `ok: false`;
- `sign` returns a hash derived from the raw bytes before broadcast; `broadcast` ignores known transactions;
- `getTxStatus` returns `pending` for signed-but-unsent, `expired` for unknown, and `amountOut` for `watch`;
- `failNextTxs` and `feeMultiplier` are test hooks for on-chain failures and gas spikes.

`apps/server/test/pipeline.test.ts` runs the full engine (monitor, planner, scheduler, executor, forwards, recovery)
against it. The executor never sends simulator transactions to a real network, and the simulator is always paper.

## Checklist

- [ ] `ChainKey`, `CHAINS` entry, `DexId`s; `normalizeAsset` correct for the address format.
- [ ] Config: default RPC, `DIVERSIFY_RPC_<CHAIN>`, `.env.example`; README configuration table.
- [ ] Driver (or EVM config entry) implementing every method above; registry branch for a new family.
- [ ] `defaultConfirmations` justified by the chain's reorg/finality model; `defaultGasReserve` covers ~20+ economy
      swaps plus any rent/storage deposits.
- [ ] DEX and token addresses verified against official sources and on-chain; source noted next to each.
- [ ] HD path in `vault/hd.ts` matching the chain's common wallets.
- [ ] Prices, token providers, icons, panel chain icon.
- [ ] Own transactions and `ignoreSenders` excluded from deposits; failed transactions excluded.
- [ ] `expired` only when provable; re-broadcast idempotent.
- [ ] No secret in logs or errors (grep your error paths).
- [ ] Tests below pass; `pnpm typecheck` and `pnpm test` green.
- [ ] Tested end to end on the chain's testnet in paper mode, then live with a few dollars.

## Required tests

Put them in `apps/server/test/<family>/`, against a fake RPC (see `test/evm/fake-rpc.ts`, `test/solana/helpers.ts`).
No test may need a real network or a funded key.

- **Keys:** `generateKey` and `addressFromSecret` agree; `parseSecret` accepts each supported format and rejects
  malformed input without echoing it; wrong key length throws; `isValidAddress` accepts valid and checksummed forms
  and rejects near-misses.
- **Heights:** safe height = head minus confirmations (or the commitment level), floored at zero.
- **Scanning:** null cursor returns nothing and starts at `toHeight`; resuming from a cursor returns each deposit
  exactly once; the same range yields identical ids; capped slices return the last fully covered cursor; own and
  `ignoreSenders` transactions are skipped; failed transactions are skipped; native and token deposits both found;
  a corrupt cursor is rejected.
- **Quotes and building:** `minOut` matches slippage; impact computed; zero-output route rejected; stale quote
  refused; mismatched payload refused; approvals present only when needed; `dependsOnPrevious` set.
- **Simulation:** a revert returns `ok: false` with the reason; an RPC failure throws.
- **Signing:** correct chain id/network, nonce or blockhash, fee level mapping (`economy <= standard <= fast`),
  `hash` derivable from `raw`, fresh fees on every signature, refusal to sign a reverting transaction, refusal of a
  key that does not match `tx.from`.
- **Broadcast and status:** re-broadcast of a known transaction does not throw; `pending`, `confirmed` with
  `amountOut` for `watch`, `failed` with fee, `expired` only in the provable case.
- **Engine:** a pipeline test (pattern of `test/pipeline.test.ts`) with the driver faked: deposit → pot → batch →
  buy → forward, plus a restart between `signed` and `submitted` that re-broadcasts without re-signing.

## Candidate next chains

### EVM configurations (no new driver)

All three use the existing `EvmDriver`; the work is an `EVM_CHAIN_CONFIG` entry, metadata, and the fee details
below. Verify every address yourself; none are given here on purpose.

| Chain | DEXes to start with | What differs |
|---|---|---|
| **Base** (chain id 8453) | Uniswap V3 (+ V2) | OP Stack rollup: each transaction also pays an L1 data fee that `eth_feeHistory` does not show, so `estimateSwapFee` must add it (GasPriceOracle `getL1Fee`). The deepest liquidity for many tokens is on Aerodrome (Solidly-style pools), which needs a new `DexId` and quote/swap module. Sequencer ordering: private mempool, lower sandwich risk than Ethereum. |
| **Arbitrum One** (42161) | Uniswap V3, PancakeSwap V3 | ~4 blocks/s: confirmations must be set in blocks accordingly, and native-coin deposit detection by reading every block (`scanNative`) is too expensive; consider disabling it or using a trace/indexer API. Gas units include the L1 component, so `TYPICAL_SWAP_GAS` needs a per-chain value. |
| **Polygon PoS** (137) | Uniswap V3, QuickSwap | Native coin POL. EIP-1559 with a network minimum priority fee well above Ethereum's: the economy tip floor in `fees.ts` must become per-chain. Historically deeper reorgs than Ethereum: choose confirmations conservatively. |

### New drivers

| Chain | What differs from EVM/Solana |
|---|---|
| **TON** | Asynchronous message model: a swap is a chain of internal messages, so `getTxStatus` must follow the trace to the final jetton transfer and detect bounces, not read one receipt. Each owner has a separate jetton wallet contract per token; deposits are incoming internal messages to those wallets, identified by logical time + hash. Wallet contract versions (v4, v5) change the address for the same key; seqno instead of nonce; `valid_until` in the external message gives a provable expiry. TON mnemonics are not BIP-39: decide how the recovery phrase maps to TON keys. DEXes: STON.fi, DeDust (new `DexId`s). |
| **Sui** | Object model: coins are objects, a balance is the sum of coin objects, and swaps take coin objects as inputs. Deposits from transaction effects' balance changes (filter by recipient), checkpoints as heights, fast finality. `dryRunTransactionBlock` returns balance changes, which gives an exact `amountOut` in `simulate`. No blockhash expiry: a transaction becomes impossible when its input object versions are consumed; `expired` must prove that. Gas: reference gas price and gas-coin selection. Aggregators return programmable transaction blocks; verify them like Jupiter transactions (signers, programs). ed25519 keys, path `m/44'/784'/{i}'/0'/0'`. |
| **Tron** | Large share of USDT (TRC-20) deposits. Fees are energy and bandwidth, paid by burning TRX unless staked, so `estimateSwapFee` must price energy. Transactions reference a recent block and expire (~60 s by default), which gives a provable `expired`. Addresses are base58check (`T...`) over a `41`-prefixed hex form: normalize carefully, base58 is case-sensitive. secp256k1 keys as in EVM, path `m/44'/195'/0'/0/{i}`. DEX: SunSwap V2/V3. Deposits from TRC-20 Transfer events (TronGrid event API or a full node). |

For a new family, add the `ChainKind`, a driver directory under `apps/server/src/chains/<family>/`, the registry
branch, the HD path, and keep the driver free of engine logic: the engine already handles pots, limits, recovery
and forwarding for every chain.
