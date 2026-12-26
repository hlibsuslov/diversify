# New chains: what it costs in this code, and the plan

Written 2026-12-24 against branch `claude/quirky-hopper-udp8pm`. Phase 0 is built (2026-12-25, see its section); nothing else is. `docs/CHAINS.md` stays the driver contract;
this document is the inventory of what a new chain touches today, what the EVM driver does not handle on L2s, and a phased plan.

Tags on outside facts: **MEASURED** (read-only calls on 2026-12-24, about 23:30 UTC, to `https://mainnet.base.org`, Circle's
documentation pages and GeckoTerminal's API), **DOCUMENTED** (a page read that day, URL beside it), **MEMORY** (only recollection:
verify before use), **NOT FOUND**. Relay's facts are `bridge-routes`' reading of `GET api.relay.link/chains` the same day
(`docs/research/2026-12-24-bridge-routes.md`). Every address is read again from its source by whoever puts it into code.

## 1. Which chains (ranking)

From `docs/research/2026-12-24-chains-for-stocks.md` (the authority; this is its summary):

| # | Chain | Family | Stocks there | Paired with | Fits money rule 3 as is | Verdict |
|---|---|---|---|---|---|---|
| 1 | **Base** (8453) | OP Stack | Coinbase tokenized stocks ("c" tokens, native, 8 decimals, 200+ tickers, 11 iShares ETFs since 2026-12-16) | native USDC, most volume on Aerodrome Slipstream | yes (USDC, CCTP domain 6) | first |
| 2 | **Robinhood Chain** (4663) | Arbitrum Orbit, ETH gas | Robinhood Stock Tokens (native, 18 decimals, `uiMultiplier`, 190+ tickers) | **USDG** (Paxos) and WETH on Uniswap v3/v4 | **no**: Relay carries only USDG there, Circle lists no CCTP domain | second, after an owner decision |
| 3 | Arbitrum One (42161) | Arbitrum Nitro | xStocks native, Dinari (KYC), no DEX depth figure found | USDC | yes (CCTP domain 3) | cheap USDC hub, not for stocks |
| 4 | Hyperliquid (HyperCore + HyperEVM) | own (order book) | xStocks spot, unproven | USDC | n/a | not now: a driver family of its own |
| 5 | Mantle, TON, Tron, Ink, Monad, X Layer, Optimism | mixed | xStocks native, DEX liquidity about zero | | | add nothing over Solana today |

Not candidates: Avalanche (permissioned), Sui and Plume (nothing found for stocks).

The plan: Base first, Robinhood Chain second, the rest only when a measurement (rule 4: an executable quote) says so.

### Base as measured (2026-12-24)

| What | Value | How |
|---|---|---|
| Chain id | 8453 | `eth_chainId` = `0x2105` |
| Block time | **0.2 s** (5,000 blocks in 1,000 s); viem 2.58.13 says `blockTime: 200` too | two `eth_getBlockByNumber` |
| Block gas limit | 40,000,000 | head block |
| Base fee | 0.005 gwei, the same in 9 of 11 blocks (a floor); blocks 5-25% full | `eth_feeHistory` |
| Tips | p10 between 2 wei and 0.001 gwei, p50 about 0.002 gwei | `eth_feeHistory` rewards, 10 blocks |
| ETH | $1,561 | GeckoTerminal, WETH on Base |
| L2 fee of a 150,000-gas swap | 0.00000075 ETH = **$0.0012** at the base fee; $0.0035 with this driver's economy tip floor (3.9) | arithmetic |
| L1 fee, `getL1Fee` of a signed-size transaction | 180 bytes (ERC-20 transfer or approval): 6.6e-10 ETH = $0.000001. 534 bytes (a V3 swap): 2.8e-9 ETH = $0.0000044. 2,614 bytes (an aggregator swap): 1.47e-8 ETH = $0.000023 | `GasPriceOracle` `0x420000000000000000000000000000000000000F`, version 1.6.0, `isFjord`, `isIsthmus`, `isJovian` all true |
| `getL1FeeUpperBound(size)` | 1.8x, 1.1x and 1.0x of `getL1Fee` for those three | same |
| Operator fee | 0 (`getOperatorFee(150000)` = 0) | same |
| Fee formula | **`gasUsed × effectiveGasPrice + l1Fee`, exact**: tx `0x977a1289…9df3c9` spent 226,697,973,677 wei = value 16,000,000,000 + 21,000 × 10,000,000 + `l1Fee` 697,973,677 | receipt, and the sender's balance at the block and the one before |
| L1 share of a fee | 0.33% (that transfer), 0.11% (a 524,397-gas swap, tx `0xdd9d7685…cf45ba`) | receipts |
| Receipt fields | `l1Fee`, `l1GasUsed`, `l1GasPrice`, `l1BaseFeeScalar`, `l1BlobBaseFee`, `l1BlobBaseFeeScalar`, `daFootprintGasScalar` | receipt |
| State of old blocks | balance served at head − 1,000,000 blocks (2.3 days) | `eth_getBalance` |
| `eth_getLogs` on `mainnet.base.org` | **refused every time**: HTTP 429, `-32011 "request limit reached"`, `x-ratelimit-limit: 5;w=1`, about 25 tries over 10 minutes, one block or 100,000, with or without an address, while every other method answered. The container's address is shared, so the cause may be other users of it; range and retention could not be measured | curl |
| USDC | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` (Circle's address page), `decimals()` 6, a FiatToken proxy with an owner as on Ethereum | Circle docs + `eth_call` |
| USDT | `0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2`, 6 decimals, `l1Token()` = Ethereum's USDT: **a standard-bridge copy, not native**; supply $25.2M. Relay's solver carries it | `eth_call` |
| WETH | `0x4200000000000000000000000000000000000006`, 18 decimals | `eth_call` |
| CCTP | domain 6; TokenMessengerV2 `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` and MessageTransmitterV2 `0x81D40F21F12A8F0E3252Bccb954D722d4c464B64`, the same as Ethereum's rows in `cctp/config.ts:45-46`; Base Sepolia USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | developers.circle.com/cctp/references/contract-addresses, /stablecoins/usdc-contract-addresses |
| Relay | protocol id `base`; depository and both routers the same addresses as Ethereum's and BNB's pins; 41 solver addresses | `bridge-routes` |

### A Coinbase stock token as this engine would see it (MEASURED)

NVDAc `0xb20000000000000000000078ee7ce2fe4908108c`, AAPLc `0xb200000000000000000000c2e324d24d7eecd1fb` (addresses from GeckoTerminal's
pool search, not from the issuer: not yet good for rule 1).

| Read | Answer | What our code makes of it |
|---|---|---|
| `eth_getCode` | `0xef`, one byte: a precompile, no contract code to read | `analyzeEvmToken` (`analyze.ts:44-47`) and `transferRuleRisk` (`:113`) only test for empty code, so it passes as a contract |
| `name`, `symbol`, `decimals`, `totalSupply` | "NVIDIA Corporation", "NVDAc", 8, 114,837 tokens | `getTokenMeta` works; 8 decimals raise no flag |
| `owner()` | reverts | no "owner" flag |
| EIP-1967 implementation and beacon slots | zero | no "proxy" flag |
| `uiMultiplier()` | NVDAc 1.001250567…e18, AAPLc 1.000500389…e18 | **not read at all on EVM**: one token is 1.00125 shares, and the engine prices it as 1 (`price-trust.ts:212-219`, `asset-rows.ts:186-187`, `catalog.ts:693`) |
| Transfer log in a swap (tx `0xdd9d7685…cf45ba`) | standard `Transfer(from, to, value)`, 3 topics, emitted by the token address | `receivedAmount` (`driver.ts:848-860`) and the deposit scan work |
| Pools (GeckoTerminal) | NVDAc/USDC: Aerodrome Slipstream $4.52M (24 h volume $23.4M), Uniswap v3 0.3% $73k, Uniswap v4 $84k. AAPLc/USDC: Slipstream $298k, Uniswap v3 $22k | a pinned Uniswap v3 route exists but holds 1.6% (NVDAc) and 7% (AAPLc) of the USDC liquidity |

The deep pools are not standard Slipstream (`market-chains`, measured 2026-12-25, `docs/research/2026-12-24-chains-for-stocks.md`): they
are concentrated pools of Aerodrome factory `0x9cb220581b91b0c83223012fe69688b92ad07a76`, 45-byte clones with fees of 0.01-0.05% and a
6-word `slot0`; the known Slipstream quoter does not serve them, and their quoter and router are not identified. Relay does not swap
into the tokens (`UNSUPPORTED_CURRENCY`). On chain there are 38 tokens with USDC pools of $100k or more, $21.9M in all.

So: buying, receiving and scanning work unchanged. Two things are wrong without new code. `analyzeToken` and `transferRuleRisk` report a
token whose rules live in the chain's precompile and the issuer's policy registry as one that "can't change its own transfer rules":
both need a "precompile token" answer (code `0xef`) that says what is not known. And shares per token need `uiMultiplier` on EVM
(ADR 0010), or a reference price is off by the multiplier (0.125% for NVDAc today, growing).

## 2. Touch list for a new EVM chain (Base as the example)

No database change: `chain` is free text in every table (no `CHECK`, `apps/server/src/db`), settings maps are `z.record(z.string(), …)`
(`packages/shared/src/api.ts:1676-1677`).

The compiler finds only the seven exhaustive tables marked **C**. Everything else is a `Partial<Record<ChainKey, …>>`, a literal list
or a `chain === "…"` test: it compiles, and silently does the wrong or the default thing for the new chain. Those are marked **S**.

### 2.1 Data only

| # | File:line | What | |
|---|---|---|---|
| 1 | `packages/shared/src/chains.ts:3` | `ChainKey` enum (`base`, and `base-sepolia` for the testnet gate) | C |
| 2 | `packages/shared/src/chains.ts:35` | `CHAINS` row: id 8453, ETH, explorers, `defaultConfirmations`, `defaultGasReserve` | C |
| 3 | `packages/shared/src/chains.ts:151` | `CHAIN_STABLES`: USDC only (USDT on Base is a bridged copy, section 1) | C |
| 4 | `packages/shared/src/chains.ts:182` | `WRAPPED_NATIVE` (WETH predeploy) | S |
| 5 | `packages/shared/src/sources.ts:87`, `:111` | `DEFAULT_EXPLORER_NAME` (C), `BLOCKSCOUT_PUBLIC` (S) | C/S |
| 6 | `apps/server/src/config.ts:16`, `:73-82`, `:193-215` | `DEFAULT_RPC`, env names `DIVERSIFY_RPC_BASE`, `DIVERSIFY_VAULT_FACTORY_BASE`, the `rpc` and `fromEnv` maps | C |
| 7 | `apps/server/src/chains/evm/dexes.ts:61`, `:70` | `EvmChainKey`, `EVM_CHAIN_CONFIG` row (fee model, WETH, stables, Uniswap V3/V2 addresses) | C |
| 8 | `apps/server/src/chains/evm/client.ts:13` | `VIEM_CHAINS` row (id, `blockTime: 200`, Multicall3 `blockCreated: 5022` per viem) | C |
| 9 | `apps/server/src/chains/coins.ts:4`, `:10` | server `WRAPPED_NATIVE`, `STABLECOINS`. The order matters: the scheduler takes `STABLECOINS[chain][0]` as the chain's coin (`scheduler.ts:359`, `:535`, `:1825`). Without the row `isStable` is false and prices treat USDC as a token | S |
| 10 | `apps/server/src/chains/evm/uniswap-guard.ts:26` | `UNIVERSAL_ROUTER[8453]` (Uniswap API venue; off without it) | S |
| 11 | `apps/server/src/chains/evm/kyber-guard.ts:30`, `:35`; `kyber-api.ts:19` | `KYBER_ROUTER[8453]`, `KYBER_EXECUTORS[8453]`, `KYBER_CHAIN[8453] = "base"` | S |
| 12 | `apps/server/src/chains/cctp/config.ts:40`, `:91` | `CCTP_CHAINS.base` (domain 6), attestation times | S |
| 13 | `apps/server/src/chains/relay/contracts.ts:21-132` | `RELAY_CHAINS`, `RELAY_CHAIN_INFO`, depository, routers, payers (41 solvers on Base), `STABLE_DECIMALS` | S |
| 14 | `packages/shared/src/lane-routes.ts:31`, `:69` | measured cost fits: `base.USDC` against the 6 existing coin keys is 12 new Relay pairs, plus CCTP pairs. No fit, no route: `laneRoutes` only emits pairs that are in the table | S |
| 15 | `apps/server/src/tokens/providers/dexscreener.ts:71-72`, `:79`; `defillama.ts:18`; `coingecko.ts:18`, `:49`, `:51`; `tokenLists.ts:69`; `icons.ts:46`, `:49`, `:55` | provider slugs, majors, token lists, icons | S |
| 16 | `apps/server/src/tokens/catalog.ts:102`, `:174`, `:234`, `:243`; `market/service.ts:20`; `app.ts:275`; `engine/key-providers.ts:78`, `:107`, `:124` | four copies of `["ethereum", "bsc", "solana"]` and two of `["ethereum", "bsc"]` | S |
| 17 | `packages/shared/src/placement.ts:205`; `lookalikes.ts:9` | bridged copies and look-alikes on the new chain (rule 3 data, read on-chain) | S |
| 18 | `apps/web/src/components/common/chain-icon.tsx:54`; `lib/chains.ts:27`; `features/settings/advanced-model.ts:18`; `features/settings/venues-card.tsx:23-24`; `features/settings/chain-lanes-dialog.tsx:21`; `dev/mock*.ts` | icon, DexScreener slug, block time, venue chains, default lane weights, the mock API | S |
| 19 | `apps/mcp/src/asset-tools.ts:384`, `:387` | two hand-written chain enums in tool schemas | S |
| 20 | `scripts/behavior/lanes.mjs:17-18` | the lanes scenario's own chain table (only if a scenario uses the chain) | S |

### 2.2 Code

| # | File:line | What is hard-coded | For Base |
|---|---|---|---|
| 1 | `apps/server/src/chains/evm/driver.ts:707-743`, `:775-777`, `:838`; `fees.ts` | no L1 data fee anywhere (section 3.1) | add; 0.1-0.3% of the fee today |
| 2 | `apps/server/src/chains/evm/driver.ts:222`, `:260` | fast polling only when `chain === "bsc"` | data (`pollMs`): Base's blocks are 0.2 s |
| 3 | `apps/server/src/engine/lane-gas.ts:38` | `signingRoom`: room for twice the estimate only when `chain === "ethereum"`. Base is EIP-1559 (`maxFee = 2 × base + tip`, `fees.ts:72-78`), so it would get 1 and a transfer can be refused at signing | data (from the fee model) |
| 4 | `packages/shared/src/protection.ts:39` | `costlyGas = chain === "ethereum"` | data; Base is cheap, so the default happens to be right |
| 5 | `apps/server/src/engine/coin-text.ts:10`; `relay/contracts.ts:132`; `engine/lane-funder.ts:224-225` | stablecoin decimals: `chain === "bsc" ? 18 : 6`, a private table, and `?? 6` | data (`decimals` on `CHAIN_STABLES`) |
| 6 | `apps/server/src/engine/bridge-cctp.ts:167`; `cctp/config.ts:91`, `:114` | every EVM chain is quoted with Ethereum's attestation times; "no CCTP" text names BSC | data per chain |
| 7 | `packages/shared/src/api.ts:392`; `apps/server/src/tokens/catalog.ts:76`, `:191`, `:385`, `:654-693`, `:886`; `tokens/providers/*.ts`; `packages/shared/src/price-trust.ts:212-219`, `asset-rows.ts:186-187` | stock issuers are three (`xstocks`, `ondo`, `bstocks`); shares per token are read on Solana only | a provider for Coinbase's tokens (rule 1 needs the issuer's own list) and `uiMultiplier` on EVM |
| 8 | `apps/server/src/chains/evm/analyze.ts:44-47`, `:113` | "has code" means "is a contract" | a precompile token (`0xef`) gets its own answer |
| 9 | `apps/server/src/chains/evm/fees.ts:28` | `ECONOMY_TIP_FLOOR` 0.01 gwei for every EIP-1559 chain | per chain: on Base it is twice the base fee (3.9) |
| 10 | `packages/shared/src/chains.ts:9`; `apps/web/src/lib/chains.ts:13` | `DexId`; Aerodrome needs new ids and a quote/swap module (3.7) | later phase |
| 11 | `packages/shared/src/api.ts:1677` | confirmations capped at 200 blocks | 200 blocks are 40 s on Base: decide whether that is enough (3.3) |
| 12 | `apps/server/src/vault/hd.ts:41` | EVM path for every non-Solana kind | nothing (same path, same address as on Ethereum and BSC) |

Family branches that are fine for an EVM chain (they test `kind`, not the key): `registry.ts:77`, `tradability.ts:67`,
`liquidity-budget.ts:26`, `primary-wallet.ts:47`, `rpc-probe.ts:61`, `routes-providers.ts:148`. Note `liquidity-budget.ts:26`: all
EVM chains share one measurement budget (20/min, 5,000/day), so a fourth chain thins the budget of the other two.

### 2.3 Tests

- `apps/server/test/evm/config.test.ts` (covers exactly the EVM chains of `CHAINS`; checksums) and `viem-chains.test.ts` (a pair per chain
  against `viem/chains`): add the row.
- `apps/server/test/evm/driver.test.ts`, `fees.test.ts`: new cases for the L1 fee (fake `GasPriceOracle`, a receipt with `l1Fee`), fee levels, the fee in `getTxStatus`.
- `apps/server/test/relay/checks.test.ts`, `relay/fixtures.ts`: a recorded Base quote, accepted and each field forged.
- `apps/server/test/crosschain/cctp-evm.test.ts`: Ethereum to Base and back.
- `apps/server/test/lanes/*`: a strategy with a Base lane.
- `apps/server/test/contracts`, `apps/mcp/test/contracts`: `pnpm contracts:update` (the `ChainKey` enum is in the snapshots 183 and 56
  times); say so in the PR.
- `apps/web` e2e (`mock`, `mobile`): the chain in pickers at 360 px.

### 2.4 Docs and pictures

`docs/CHAINS.md` (candidates table), `docs/CHAIN_LANES.md` (measured costs), `docs/ASSET_PLACEMENT.md` (issuer sources), `README.md:226-227`,
`.env.example:26-37`, `HANDOFF.md`, and `pnpm diagrams` (`scripts/diagrams/facts.mjs:18` reads `CHAINS`, so the pictures change).

### 2.5 What should become data

Today: about 45 places in 30 files for one EVM chain, 7 of them found by the compiler. Phase 0 (section 6) makes about 20 of the silent
ones read one row, and adds a test that names the rest when a chain is added. The pinned money tables (Relay, CCTP, routers, the
scheduler's stablecoin order) stay per-file and hand-checked: they are the point of money rule 4. That is the difference between a
week and a day for the second and third EVM chain.

## 3. What the EVM driver does not handle on an L2

Checked against the code; each row says what is there today.

| # | Topic | Code today | Gap | Size |
|---|---|---|---|---|
| 3.1 | L1 data fee, OP Stack | `estimateSwapFee` is `150,000 × effectiveGasPrice` (`driver.ts:707-708`), `simulate` and `estimateTransferFee` are `gas × price` (`:727-743`), `getTxStatus` books `gasUsed × effectiveGasPrice` (`:838`), the signing ceiling is `maxFee / gas` (`:777`) | all leave the L1 fee out. On Base today that is 0.1-0.3% of a fee of a fifth of a cent (MEASURED): a books error of $0.000001-$0.00002 a transaction, no limit is at risk. A send of the whole coin balance is short by the L1 fee and refused by the node | S |
| 3.2 | L1 data fee, Arbitrum | same lines | `eth_estimateGas` already includes the L1 part and the receipt's `gasUsed` too (DOCUMENTED: docs.arbitrum.io/for-devs/concepts/fees), so signing and books are right; only the fixed `TYPICAL_SWAP_GAS = 150_000n` (`fees.ts:10`) under-estimates before a quote | S |
| 3.3 | Finality | `getSafeHeight = head − confirmations` (`driver.ts:315-318`), settings cap 200 blocks (`api.ts:1677`) | depth in blocks is the only model: no `safe`/`finalized` tag. At 0.2 s blocks the cap is 40 s | S, plus a decision |
| 3.4 | Deposit scanning at fast blocks | coin deposits are proved absent from balance and nonce (`scan.ts:134-150`), blocks are read only on doubt; logs 2,000 blocks × 50 requests a scan (5.5 h of Base a scan); nodes that drop old logs are handled (`logs.ts:26-36`, `scan.ts:167-174`) | built (the `docs/CHAINS.md` note on Arbitrum is out of date). What shrinks is time: a node that keeps 10,000 blocks keeps 33 minutes of Base. And `mainnet.base.org` served no logs at all to this container (section 1): a 429 is an outage to `logs.ts:55` and is retried, so with that node alone a scan never finishes | none in code; **the default RPC list must hold a node verified to serve logs, and an own RPC is advised** |
| 3.5 | Polling a sent transaction | `pollMs` only for BSC (`driver.ts:260`) | Base (0.2 s) and Arbitrum-class chains wait the default tick | S (data) |
| 3.6 | Stablecoin decimals | three places (2.2 #5) | Base USDC is 6 (MEASURED), so the defaults are right by accident; a chain with a new stable is silently 6 | S (data) |
| 3.7 | DEXes | pinned routes are Uniswap-V2-like and Uniswap-V3-like only (`dexes.ts:20-44`, `quote.ts`) | Aerodrome's concentrated pools (tick spacing instead of fee tier, own quoter and router) and Solidly pools (stable/volatile flag) fit neither. They hold 93-98% of the USDC liquidity of the two tokens measured, and the stock pools belong to a newer factory whose quoter and router are not identified yet (section 1) | L, and blocked on finding and verifying those contracts |
| 3.8 | Venues | KyberSwap and the Uniswap API are compared with the pinned route; when the pinned route fails, any venue's quote is taken (`venue.ts:66-68`) | the cheap way to Aerodrome's depth: pin `KYBER_ROUTER[8453]` and verify the executors. A pinned Uniswap v3 route exists for the megacaps (thin), so small buys have a fallback; vaults and direct delivery use pinned routes only (`driver.ts:453`) | S (data) + risk |
| 3.9 | Economy tip floor | `ECONOMY_TIP_FLOOR = 0.01 gwei` (`fees.ts:28`), tuned to mainnet | Base's base fee is 0.005 gwei and real p10 tips are under 0.001 gwei, so economy pays 0.015 instead of about 0.006 gwei: 2.7 times, $0.0035 instead of $0.0013 a swap. `standard` is lifted to the same floor | S (data) |
| 3.10 | RPC limits | per-node log spans learnt at run time (`logs.ts`), nodes in turn with a 2 s cut (`client.ts:49-84`) | nothing chain-specific in code; see 3.4 | data |
| 3.11 | Block time | three copies: `client.ts:26` (BSC 750 ms, viem's value), `driver.ts:222` (750), `advanced-model.ts:23` (450) | they disagree today; one number per chain | S (data) |
| 3.12 | Precompile tokens, `uiMultiplier` | section 1 | Coinbase's and Robinhood's stock tokens both carry a multiplier | M |

### 3.1 in detail (OP Stack: Base, Ink, Optimism)

MEASURED on Base (section 1): the predeploy `GasPriceOracle` at `0x420000000000000000000000000000000000000F` answers
`getL1Fee(bytes)` for a serialized transaction and `getL1FeeUpperBound(uint256 size)`; the receipt carries `l1Fee`; the sender pays exactly
`gasUsed × effectiveGasPrice + l1Fee`; the operator fee is zero today but the oracle has `getOperatorFee`, so read the receipt's
`operatorFee` too when it is there.

Design: `EvmChainConfig.l1Fee: { type: "none" } | { type: "op-stack"; oracle: Address } | { type: "arbitrum" }`.

- `getTxStatus`: `fee = gasUsed × effectiveGasPrice + l1Fee (+ operatorFee)`. viem's plain receipt type drops the fields: read them
  with `viem/op-stack`'s receipt formatter on the chain definition (a small import, not the `viem/chains` barrel `client.ts:8-11` avoids)
  or from the raw `eth_getTransactionReceipt`.
- `estimateSwapFee`, `estimateApprovalFee`, `estimateDeliveryFee`: add `getL1FeeUpperBound(size)` with 700 bytes for a swap and 200
  for a transfer or approval, cached with the fee snapshot.
- `simulate`, `estimateTransferFee`: add `getL1Fee(serialized unsigned tx plus 67 bytes for the signature)`; `maxFee` includes it.
- `sign`: the ceiling becomes `(maxFee − l1Fee) / gas`.
- `"arbitrum"`: only a per-chain `typicalSwapGas`, measured with `eth_estimateGas` as `fees.ts:6-8` did for mainnet.

### 3.3 in detail

Base produces a block every 0.2 s (MEASURED); Arbitrum One about every 0.25 s (third-party figure; Arbitrum's docs say intervals vary
and advise against counting blocks). Circle attests a Base burn after 1 block for a fast transfer and about 65 Ethereum blocks (13 to
19 minutes) for a standard one (DOCUMENTED: Circle's supported-chains page). Proposed default for Base: 100 blocks (20 s), to confirm on
the testnet gate; the schema's cap of 200 gives 40 s at most. Whether a $100 deposit should wait longer than 40 s for a sequencer's
block is the owner's call; if yes, the cleaner answer is `finality: { tag: "safe" }` (a block that reached L1) for chains whose nodes
serve the tag, a behaviour change with its own tests, not part of the first phases.

## 4. By family

| Family | Chains | Driver | Needs beyond section 2 |
|---|---|---|---|
| OP Stack | **Base**, Ink, Optimism, (Mantle, X Layer: verify) | `EvmDriver` | 3.1; Aerodrome/Velodrome for depth (3.7) |
| Arbitrum Nitro / Orbit | Arbitrum One, **Robinhood Chain** | `EvmDriver` | 3.2, 3.5; Orbit chains have their own gas token and bridge rules per chain: read each chain's docs. Robinhood: USDG (below), `uiMultiplier` (3.12) |
| Other EVM | Monad, HyperEVM, Polygon | `EvmDriver` | per-chain minimum tip (3.9), reorg depth; HyperCore's order book is not reachable through it |
| TVM (Tron) | Tron | new | energy and bandwidth pricing, base58check addresses, TRC-20 events, SunSwap; `docs/CHAINS.md` has the outline |
| TON | TON | new | async messages, jetton wallets, non-BIP-39 keys; stocks trade by RFQ/escrow (STON.fi Omniston), not pools |
| Move (Sui) | Sui | new | object model; nothing found for stocks |

A new family costs: a `ChainKind` (contract change), a driver directory, the registry branch (`registry.ts:72-97`), an HD path (`hd.ts:41`,
`:46`), address checks in five places that assume "not Solana means EVM" (`packages/shared/src/chains.ts:230`, `apps/web/src/lib/chains.ts:36-41`,
`address-check.ts:43`, `token-check.ts:84`, `routes-keys.ts:243`), a guard for the venue's transactions (the size of `solana/swap-guard.ts`,
594 lines), and the whole "Required tests" list of `docs/CHAINS.md`. Weeks, not days. With DEX liquidity for stocks near zero on every
non-EVM candidate, none is planned.

### Robinhood Chain: what is different

- **Stablecoin.** Relay's solver carries only USDG there (`0x5fc5360d0400a0fd4f2af552add042d716f1d168`, 6 decimals), no USDC and no
  USDT; it also carries USDG on Ethereum and Solana (`bridge-routes`, `/chains`, 2026-12-24). Circle's domain table has no Robinhood
  Chain. Money rule 3 says money moves between chains only as USDT or USDC, and `StableCoin` is those two
  (`packages/shared/src/lanes.ts`). So a lane there is an **owner decision and an ADR**: USDG becomes a third lane coin on that chain
  (the source side swaps USDC to USDG, or Relay does it in the transfer).
- **Shares per token.** `uiMultiplier`, as on Base (3.12).
- **Issuer list.** A provider for Robinhood's own token list (rule 1).
- Chain id 4663, ETH gas, testnet 46630 (DOCUMENTED: bitquery.io and quicknode.com guides; the official list is said to be
  docs.robinhood.com/chain/protocol-contracts, not read). Relay: protocol id `robinhood`, the same depository and routers, 31 solvers.
- Eligibility: not offered to US, UK, Canadian, Swiss persons; no on-chain allowlist found. The owner's call, not the engine's.

## 5. Bridges and native stablecoins

Circle's table (developers.circle.com/cctp/concepts/supported-chains-and-domains, read 2026-12-24) and Relay's `/chains` (`bridge-routes`).

| Chain | Native dollar coin | Circle CCTP V2 | Relay |
|---|---|---|---|
| Base | USDC (USDT is a bridged copy) | domain 6, standard and fast; standard 13-19 min; fast fee 1.3 bps (`bridge-routes`, live fee API) | yes: USDC and bridged USDT, 41 solvers |
| Arbitrum One | USDC; USDT `0xfd086b…bb9` | domain 3, standard and fast (1.4 bps) | yes: USDC and USDT, 1 solver |
| Robinhood Chain | USDG | not a domain | yes: USDG only, 31 solvers |
| Ink | USDC | domain 21, standard and fast | not read |
| Optimism | USDC | domain 2, standard and fast | not read |
| X Layer | | domain 37, standard and fast | not read |
| Monad | USDC | domain 15, standard only | not read |
| HyperEVM | USDC | domain 19, standard only | `hypevm` is a Relay VM type |
| Sui | USDC | domain 8, standard only | no `suivm` VM type found |
| BNB Smart Chain | | domain 17, USYC only (as `cctp/config.ts:11` says) | pinned today |
| Mantle, Tron, TON | USDT (Tron, TON) | not in the table | Tron (`tvm`) and TON (`tonvm`) are Relay VM types |

Relay's existing pins (`relay/contracts.ts`: depository, routers, Solana program and vault, every solver list) equal `/chains` today
(`bridge-routes`). A long solver list changes more often, and a payment from an unpinned solver is not taken for a transfer's
(`contracts.ts:73-77`): Base's 41 are a maintenance cost of that lane.

Two facts about this engine that matter here:

1. **No CCTP route is executable on mainnet today.** `cctpSupport` (`cctp/config.ts:104-129`) executes EVM to EVM only, and the only
   mainnet EVM row is Ethereum. Base makes Ethereum to Base and back the first executable pair with rows only; `LANE_RUNNABLE` is `relay`
   only (`lane-routes.ts:85`), so lanes would still not use it. Whether a lane should is `bridge-routes`' and `lane-engine`'s question.
2. **Relay needs four pinned tables per chain** (`relay/contracts.ts`): chain info, depository, routers, payers.

## 6. The plan

Each phase ships and is tested alone. Gates are the checklist of `docs/CHAINS.md`: tests, paper on mainnet, the testnet end to end,
then a few dollars live by the owner. Live trading and lane transfers stay owner switches (money rule 2); a new lane's first transfer
waits for the owner's approval of its quote (ADR 0005) with no new code.

| Phase | What | Behaviour | Gate | Size | Owner decision |
|---|---|---|---|---|---|
| **0** | Chain facts as data (**built** 2026-12-25) | none | `pnpm behavior` same, contracts untouched | M (a day) | no |
| **1** | Base, paper: rows, L1 fee, tip floor, polling and confirmations as data, `base-sepolia` | new chain, off unless in `DIVERSIFY_CHAINS` | unit tests; a week of paper on Base mainnet (fee estimates against receipts, a node that serves logs); Base Sepolia end to end | M | confirmations: 40 s cap or the `safe` tag |
| **2** | Base stocks: issuer provider, `uiMultiplier` on EVM, precompile answer in `analyzeToken`, KyberSwap pinned for 8453, measurement | placement can recommend Base | liquidity profiles of 20 tickers at $10-$1k through the pinned route and through Kyber; `self-check` rows; tiny live buy by the owner | M | no, if the issuer publishes a list; yes, if addresses must be pinned by hand (rule 1) |
| **3** | Base lanes: Relay tables for Base, 12 measured fits, CCTP rows | money can reach Base | forged-quote tests; paper lane; first live transfer approved by the owner | M | no |
| **4** | Aerodrome's stock pools as a pinned route | the pinned route reaches the deep pools | only if Phase 2 shows Kyber alone is not enough (outages, guard refusals, vault users); first find the factory's quoter and router in Aerodrome's own deployment list and read them on-chain | L | no |
| **5** | Robinhood Chain | new chain, USDG | as 1-3 | L | **yes**: USDG (ADR), eligibility |
| later | Arbitrum One as a USDC hub; any non-EVM family | | a measurement that shows liquidity | S / XL | |

After Phase 0 and 1, a further OP Stack or plain EVM chain is rows and tests: about a day, plus the hand verification of addresses.

### Phase 0: chain facts as data

**Built 2026-12-25** on branch `wave2/chains`, six commits, one per step, in the order below. No chain was added, `pnpm contracts:update`
was not run, both `snapshots/` directories and the README's pictures are untouched, and `pnpm behavior` finds all 15 scenarios `same`
against the commit before it. What differs from the text below, which is left as it was specified:

- **`coin-text.ts` does not call `stableOf`.** It keeps its exact comparison (`s.address === asset`) and takes `stable.decimals` from the
  row. `stableOf` lower-cases an EVM address first, so a message about a mixed-case address would name the coin where today it says
  "an unknown amount of 0x…": a change of text, so not Phase 0's. Nothing came to call `stableOf`, and it was removed on
  2026-12-26.
- **Step 3**: the slugs are an exported `ChainSlugs` interface; `asset-tools.ts` builds the three-chain enum once as `MainnetChain`
  (the line was too long otherwise); `key-providers.ts` has one helper, `pinnedOn(routers)`, for both router tables; `BLOCK_TIME_MS`
  stays an exported record, derived from `blockTimeMs`. The two places the plan was unsure of were checked first: the MCP contract
  snapshot is byte-identical with `ChainKey` and the derived enum, and the behaviour check is `same` with the `key-providers.ts` rows.
- **Step 4 was kept**: the types did not fight back. A template type (`EnvSuffix`) keeps `e.DIVERSIFY_RPC_BSC_TESTNET` typed; the four
  EVM keys of the factory variables are still named once, in that type. `loadConfig` was compared with the old one on four
  environments (defaults, overrides, deprecated names, unknown variables): the same object, keys in the same order.
- **Step 5**: `ICONS` is not exported, so the panel's test (`apps/web/test/chain-icon.test.ts`, where the panel's unit tests live)
  renders `ChainIcon` and looks for the simulator's flask.
- **Step 6**: the rule counts lines, comments left out, and the list must equal what is found (as `signing` does), so it fails both
  when a file gains a line and when it loses one. The first run found 6 lines in 5 files: `chains.ts` (the enum), `relay/contracts.ts`
  (`RELAY_CHAINS`), `cctp/config.ts`, `catalog.ts:234` and `venues-card.tsx` (2). `chain-lanes-dialog.tsx`, `xstocks.ts` and `ondo.ts`
  have no such line.
- `EvmDriver.pollMs` is now always assigned (`undefined` where the chain has no row), where it was left unset before.

A refactoring in the sense of `docs/design/refactoring.md`: no route, schema, text, request or transaction changes for the seven
existing chains. It never runs `pnpm contracts:update`. It adds no chain. Six steps, each a commit that passes on its own; stop after
any of them and what is done still stands.

**Not to be touched** (each differs between chains in a way a shared row would change, or is guard data):

- `apps/server/src/chains/coins.ts` (`STABLECOINS`: the order is behaviour, `scheduler.ts:359`; it has DAI and FDUSD, and no Sepolia row
  although `CHAIN_STABLES` has one; `WRAPPED_NATIVE` has Solana and no testnets, the shared one the reverse).
- `apps/server/src/api/routes-vaults.ts:20-23` and `tokens/icons.ts:49-53` (two more wrapped-coin tables with their own key sets).
- `apps/server/src/chains/relay/*` (the guard and its tables, `STABLE_DECIMALS` included), `chains/cctp/*`, `engine/bridge-cctp.ts`.
- `EVM_CHAIN_CONFIG`'s addresses, `uniswap-guard.ts`, `kyber-guard.ts`, `packages/shared/src/lane-routes.ts`, `placement.ts`,
  the stock providers (`xstocks.ts`, `ondo.ts`, `bstocks.ts`), `catalog.ts`'s issuer branches (`:191`, `:385`, `:654-693`, `:886`).
- `apps/web/src/dev/*`, `scripts/behavior/*`, anything under `test/` that exists (new test files only).

**Step 1. Shared data** (`packages/shared/src/chains.ts`; plain TypeScript, no zod schema changes)

```ts
export interface ChainStable { address: string; symbol: string; decimals: number }

export interface ChainMeta {
  // …existing fields, unchanged…
  /** Typical time between blocks, ms. Absent: no estimate is shown (Solana counts commitment, the simulator nothing). */
  blockTimeMs?: number;
  /** How many times the fee estimate a lane transfer needs room for before it is signed (engine/lane-gas.ts). Absent: 1. */
  signingRoom?: 2;
  /** Network fees are large enough to shape the protection limits (shared/protection.ts). Absent: false. */
  costlyGas?: true;
  /** A testnet's mainnet: its coin looks like that one's (tokens/icons.ts). */
  mainnet?: ChainKey;
  /** This chain's name at each provider. Absent: the provider is not asked for this chain. */
  slugs?: {
    dexscreener?: string;      // API and site
    dexscreenerSite?: string;  // site only (a testnet the API is never asked about)
    defillama?: string;
    trustwallet?: string;
    coingeckoPlatform?: string;
    coingeckoCoin?: string;
    kyber?: string;
  };
}
```

Values, exactly today's:

| Chain | `blockTimeMs` | `signingRoom` | `costlyGas` | `mainnet` | `slugs` |
|---|---|---|---|---|---|
| `ethereum` | 12000 | 2 | true | | dexscreener `ethereum`, defillama `ethereum`, trustwallet `ethereum`, coingeckoPlatform `ethereum`, coingeckoCoin `ethereum`, kyber `ethereum` |
| `bsc` | 450 | | | | dexscreener `bsc`, defillama `bsc`, trustwallet `smartchain`, coingeckoPlatform `binance-smart-chain`, coingeckoCoin `binancecoin`, kyber `bsc` |
| `solana` | | | | | dexscreener `solana`, defillama `solana`, trustwallet `solana`, coingeckoPlatform `solana`, coingeckoCoin `solana` |
| `sepolia` | 12000 | | | `ethereum` | dexscreenerSite `sepolia` |
| `bsc-testnet` | 450 | | | `bsc` | |
| `solana-devnet` | | | | `solana` | |
| `mock` | | | | | |

`CHAIN_STABLES` `decimals`: 6 for Ethereum's two, Solana's two, Sepolia's USDC and the simulator's mUSD (`mock/driver.ts:33`); 18 for
both of BNB Smart Chain's. New exports:

```ts
/** The pinned stablecoin `asset` is on `chain`, or null. `asset` in any case; compared as normalizeAsset gives it. */
export function stableOf(chain: ChainKey, asset: string): ChainStable | null;
/** The chains real money is on, in CHAINS order: ["ethereum", "bsc", "solana"] today. */
export const MAINNET_CHAINS: readonly ChainKey[];   // keys of CHAINS with testnet === false
/** "bsc-testnet" → "BSC_TESTNET": the suffix of DIVERSIFY_RPC_* and DIVERSIFY_VAULT_FACTORY_*. */
export function envSuffix(chain: ChainKey): string;
```

`mock` has `testnet: true` (`chains.ts:130`), so `MAINNET_CHAINS` needs no special case for it. `packages/shared` has no
test runner (`package.json:11`): the unit tests go to `apps/server/test/chains/chain-data.test.ts` (new): `MAINNET_CHAINS` is exactly
`["ethereum", "bsc", "solana"]`, `envSuffix("bsc-testnet")` is `BSC_TESTNET`, `stableOf` on a mixed-case EVM address, on a Solana mint,
and null for a token that is not pinned.

**Step 2. Server data** (`apps/server/src/chains/evm/dexes.ts`, `client.ts`, `driver.ts`)

`EvmChainConfig` gains `pollMs?: number` (750 on `bsc` and `bsc-testnet`, nowhere else). `driver.ts:260` becomes
`this.pollMs = this.cfg.pollMs;` placed after `this.cfg` is set (`:262`); `BSC_POLL_MS` (`:222`) goes, its comment moves to the field.
`VIEM_CHAINS` (`client.ts:13-46`) stays as it is: it is already one row per chain and `viem-chains.test.ts` guards it.

**Step 3. Call sites**

| File:line | Today | Becomes |
|---|---|---|
| `engine/coin-text.ts:8-11` | `decimals: chain === "bsc" ? 18 : 6` | `const s = stableOf(chain, asset); return s ? { symbol: s.symbol, decimals: s.decimals } : null;` |
| `engine/lane-gas.ts:38` | `chain === "ethereum" ? 2 : 1` | `CHAINS[chain].signingRoom ?? 1` (return type stays `1 \| 2`) |
| `packages/shared/src/protection.ts:39` | `chain === "ethereum"` | `chain !== null && CHAINS[chain].costlyGas === true` |
| `tokens/icons.ts:46`, `:55` | `TRUSTWALLET`, `COIN_HOME` tables | `CHAINS[chain].slugs?.trustwallet`, `CHAINS[chain].mainnet` |
| `tokens/providers/dexscreener.ts:71-72` | two tables | `DEXSCREENER_CHAIN[c]` → `CHAINS[c].slugs?.dexscreener`; `CHAIN_BY_DEXSCREENER_ID` built once from the same field |
| `tokens/providers/defillama.ts:18` | table | `CHAINS[c].slugs?.defillama` |
| `tokens/providers/coingecko.ts:49`, `:51` | two tables | built once from `coingeckoPlatform` and `coingeckoCoin`; the `RankedChain` type (`:18`) stays |
| `chains/evm/kyber-api.ts:19` | `{ 1: "ethereum", 56: "bsc" }` | built once from chains with `evmChainId` and `slugs.kyber`; still exported as `KYBER_CHAIN` |
| `apps/web/src/lib/chains.ts:27` | table with `sepolia` | `CHAINS[c].slugs?.dexscreener ?? CHAINS[c].slugs?.dexscreenerSite` |
| `apps/web/src/features/settings/advanced-model.ts:18-25` | `BLOCK_TIME_MS` table | `CHAINS[k].blockTimeMs`; keep the export name as a function or a derived record, its comments move to `chains.ts` |
| `tokens/catalog.ts:102`, `:174`; `market/service.ts:20`; `app.ts:275`; `config.ts:45` | `["ethereum", "bsc", "solana"]` | `MAINNET_CHAINS` (in `catalog.ts:102` typed `as readonly RankedChain[]`) |
| `tokens/catalog.ts:243` | `!chain \|\| chain === "ethereum" \|\| chain === "bsc" \|\| chain === "solana"` | `!chain \|\| MAINNET_CHAINS.includes(chain)` |
| `engine/key-providers.ts:124` | `["ethereum", "bsc", "solana"]` | `[...RELAY_CHAINS]` (`chains/relay/contracts.ts:21`, read-only import) |
| `engine/key-providers.ts:78`, `:107` | `["ethereum", "bsc"]` | `MAINNET_CHAINS` filtered by `UNIVERSAL_ROUTER[id]` / `KYBER_ROUTER[id]` being pinned (as `registry.ts:40-56` does) |
| `apps/mcp/src/asset-tools.ts:384` | hand-written 7-key enum | `ChainKey` (already imported, `:12`; same order, so the same JSON schema) |
| `apps/mcp/src/asset-tools.ts:387` | `z.enum(["ethereum", "bsc", "solana"])` | `z.enum(MAINNET_CHAINS as [ChainKey, ...ChainKey[]])` |

Left as it is: `tokens/catalog.ts:234` (it adds Sepolia: a list of chains with a token-list source, to be derived from `tokenLists.ts`
when that file gets a row for a new chain), `engine/lane-funder.ts:224-225` (`?? 6` is never reached for a Relay chain),
`apps/web/src/features/settings/venues-card.tsx:23-24` (the panel cannot read the server's router pins).

**Step 4. Config** (`apps/server/src/config.ts`; drop this step if the types fight back, it is the least valuable)

The six `DIVERSIFY_RPC_*` and four `DIVERSIFY_VAULT_FACTORY_*` schema entries (`:73-82`) and the `vaultFactory`, `rpc` and `fromEnv.rpc`
maps (`:193-215`) are built by a loop over `CHAINS` with `envSuffix`: an RPC variable for every chain but `mock` (`rpc.mock` stays `[]`),
a factory variable for every `kind === "evm"` chain. Variable names, defaults (`DEFAULT_RPC`, `:16-22`, stays a table) and the resulting
`Config` object are identical; `test/config-env.test.ts` passes unchanged.

**Step 5. A test that names what a new chain still needs** (`apps/server/test/chains/coverage.test.ts`, new)

For every key of `MAINNET_CHAINS`: `CHAIN_STABLES` is not empty and each entry's `decimals` equals `relayStable(chain, address).decimals`
where the chain is a Relay chain; every `CHAIN_STABLES` address is in `coins.ts` `STABLECOINS[chain]`; `config.rpc[chain]` has a
default; `slugs.dexscreener` is set; `coins.ts` `WRAPPED_NATIVE[chain]` is set; where `kind === "evm"`: `isEvmChainKey`, a `VIEM_CHAINS`
row, and shared `WRAPPED_NATIVE[chain]` equals `EVM_CHAIN_CONFIG[chain].wrappedNative.address` lower-cased, and each
`EVM_CHAIN_CONFIG[chain].stables` entry that is in `CHAIN_STABLES` has the same decimals. And for the panel
(`apps/web`, a unit test beside `chain-icon.tsx`): every key of `CHAINS` but `mock` has an icon.

**Step 6. A rule that keeps it so** (`apps/server/test/code-rules/code-rules.test.ts` and `exceptions.json`)

A new `describe`: in `apps/*/src` and `packages/*/src` (not `apps/web/src/dev`), no line matches
`/[!=]==\s*"(ethereum|bsc)"/` and none holds an array literal with two or more of `"ethereum"`, `"bsc"`, `"solana"`, except the lines
listed in `exceptions.json` under a new key `chainLiterals` as `{ "path": count }`. Like the other rules: the test fails when a file's
count grows and when a listed file has fewer than listed. The list starts with what Phase 0 leaves: `chains.ts` (the enum),
`config.ts` if step 4 was dropped, `catalog.ts`, `cctp/config.ts`, `relay/contracts.ts`, `venues-card.tsx`, `chain-lanes-dialog.tsx`,
`xstocks.ts`, `ondo.ts` and whatever else the first run prints. `=== "solana"` and `=== "mock"` are not covered: they name a family
or the simulator, and there are over a hundred.

**Found on the way** (not fixed in Phase 0; each its own PR, per `refactoring.md`)

- `signingRoom` is 1 on Sepolia though its fees are EIP-1559 (`lane-gas.ts:38`, `fees.ts:72-78`): should follow the fee model.
- BSC's block time is 750 ms in `client.ts:26` and `driver.ts:222`, 450 ms in `advanced-model.ts:23`.
- CCTP quotes every EVM source with Ethereum's attestation times (`bridge-cctp.ts:167`).
- Sepolia's USDC is in `CHAIN_STABLES` but not in `coins.ts` `STABLECOINS`, so it is not priced at $1 there (`prices.ts:26`).
- Four wrapped-coin tables with four key sets (shared `chains.ts:182`, `coins.ts:4`, `routes-vaults.ts:20`, `icons.ts:49`).
- `docs/CHAINS.md` still says native deposit detection reads every block; `scan.ts:134-150` no longer does.

**Tests that must stay green, unedited:** `test/evm/config.test.ts`, `test/evm/viem-chains.test.ts`, `test/evm/driver.test.ts`,
`test/coin-text.test.ts`, `test/config-env.test.ts`, `test/relay/checks.test.ts`, `test/lanes/*`, `test/crosschain/*`, `test/fees.test.ts`,
`test/protection.test.ts`, `test/key-providers.test.ts`, `test/tokens/*`, `test/market/*`, `test/contracts/*` and
`apps/mcp/test/contracts/*` (snapshots byte-identical), the panel's unit tests and its `mock` and `mobile` e2e. Then the whole set of
`AGENTS.md`.

**What the nets must say:** `pnpm behavior origin/main HEAD`: all 15 scenarios `same` (not `same*`), `lanes` included;
`pnpm speed origin/main HEAD`: within 5%; `git diff --stat` on both `snapshots/` directories: empty; `pnpm diagrams`: no change;
`pnpm ci:lint` and `pnpm -r typecheck` clean. If one of them differs, the step that caused it is reverted, not the net.

### Phase 1 in short (Base, paper)

Rows of section 2.1 (#1-9, 15, 18) for `base` and `base-sepolia`; `l1Fee` as in 3.1; the tip floor and `pollMs` per chain;
`signingRoom` from the fee model; `defaultConfirmations` 100; `pnpm contracts:update` and `pnpm diagrams`, both named in the PR.
Addresses are read from their sources that day (Uniswap's Base deployments page, Circle's USDC page, the OP Stack predeploys) and
on-chain, as `dexes.ts:4-12` requires; section 1 has what was read on 2026-12-24. `DEFAULT_RPC.base` needs two endpoints, each seen
to answer `eth_getLogs` for a wallet over 2,000 blocks. Exit: a week of paper on mainnet where the estimated fee of each paper buy is
within 10% of a like transaction's receipt, and one deposit-to-buy run on Base Sepolia.

## 7. Not verified

- `eth_getLogs` on any public Base node (refused here), so the log range and retention a default endpoint gives.
- Base's reorg behaviour at 100 blocks; the gas of this driver's own swap on Base (`TYPICAL_SWAP_GAS` was measured on Ethereum).
- Whether Coinbase publishes a machine-readable list of its token addresses (rule 1), and what its policy registry can do to a holder
  (`market-chains`' proposal 4).
- Whether KyberSwap routes through the Aerodrome factory the stock pools belong to (`0x9cb2…7a76`): Phase 2's first measurement. If it
  does not, Phase 2 has only the thin Uniswap v3 pools and Phase 4 moves ahead of it.
- Whether KyberSwap's executors on Base can be verified as `kyber-guard.ts:34` asks; the router address is documented as the same on every
  chain (docs.kyberswap.com/developer-guide/aggregator-api/contracts).
- Uniswap's addresses on Base and Robinhood Chain (not read: `docs.uniswap.org` was not among the opened hosts).
- Robinhood Chain on-chain: nothing was read from it.
- Phase 0 is specified from reading the code, not built. Two things for its implementer to confirm early: the MCP contract snapshot
  is unchanged after step 3's last two rows, and `pnpm behavior` after the `key-providers.ts` rows (their lists are in an API answer).
