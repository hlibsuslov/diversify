# Bridge routes: is a second way to move USDT/USDC worth building?

Research, 2026-12-24. Question: the best way to move USDT/USDC between Solana, BNB Smart Chain and Ethereum (later Base, Arbitrum,
Robinhood Chain) at $5 to $1,000, against keeping Relay alone. Nothing here changes a rule; the two points that would are marked
**owner decision**.

**Answer: nothing is worth adding for cost.** A realistic owner pays Relay **$0.12 to $1.75 a month** for every move between
chains; that whole sum is the ceiling of what any other route could save, and the best real candidate (CCTP for USDC between
Ethereum and Solana) saves **$0.02 to $0.18 a month**. A second route is worth something only as resilience, and there the cheap
steps come first: the Relay key before 2027-01-09, and a route model that follows Ethereum gas.

## How this was read

| Mark | Meaning |
|---|---|
| MEASURED | this repo's recorded Relay quotes: `apps/server/test/fixtures/relay-quotes-2026-12-17.jsonl` (60 quotes, $10 and $1,000) and `apps/server/test/fixtures/relay/` (8 quotes, 2026-12-18) |
| DOCUMENTED | a provider's own page, **as a search engine summarised it on 2026-12-24** |
| SECONDARY | a third party's page, same way |
| MEMORY | only the author's memory (knowledge to mid-2026) supports it: check before building on it |
| NOT FOUND | looked for, not found |

**Later the same day the network was opened: the next section is measured and read directly, and where it differs from the
rest of the document it is the one to trust.** At first this container could not reach `docs.relay.link`, `api.relay.link`, `developers.circle.com` or `iris-api.circle.com` (refused by the
network policy), so **no page was read directly and no fresh quote was taken**: the 12-17 and 12-18 recordings are the only
measurements. Every DOCUMENTED figure below should be read once on the page itself before code depends on it.

## Measured again, 2026-12-24 23:42 to 2026-12-25 00:23 UTC

The network was opened after the first version of this document. 96 keyless `/quote/v2` quotes, read-only, 20 s apart, nothing
signed: every pair of the six stablecoins between the three chains, and Base USDC to and from Solana USDC, BNB USDT, BNB USDC and
Ethereum USDC, each at $10, $100 and $1,000. Recorded cut to the fields of the 12-17 file in
`apps/server/test/fixtures/relay-quotes-2026-12-24.jsonl` (added per row: the time, Relay's gas and service parts, the origin
coin's price). Relay still answers without a key; every answer carries `Sunset: Tue, 23 Feb 2027` and `throttledFrom 2027-01-09`.
No 429 was met.

At the moment of measuring (MEASURED): Ethereum `eth_gasPrice` 0.067 gwei at the start and 0.070 gwei at the end
(ethereum-rpc.publicnode.com); Base 0.006 gwei (mainnet.base.org); BNB Smart Chain's node was not reachable from here; prices
inside the quotes: ETH $1,557 to $1,563, BNB $462 to $464, SOL $60.7 to $61.6. The 12-17 fit holds about 0.25 gwei.

Cost = in − out + origin gas. Fixed and share are the line through $10 and $1,000, as on 12-17; "service" is the slope of
Relay's own service fee, without the price between the coins. The last four columns hold the model in `lane-routes.ts` against
this measurement (model − measured, USD).

| From → to | $10 | $100 | $1,000 | Fixed | Share, bps | Service, bps | Model: fixed + bps | at $10 | at $100 | at $1,000 |
|---|---|---|---|---|---|---|---|---|---|---|
| base.USDC → bsc.USDC | $0.030 | $0.093 | $0.72 | $0.023 | 7.0 | 7.0 | no row | | | |
| base.USDC → bsc.USDT | $0.028 | $0.071 | $0.54 | $0.022 | 5.2 | 8.0 | no row | | | |
| base.USDC → eth.USDC | $0.035 | $0.045 | $0.12 | $0.034 | 0.8 | 0.8 | no row | | | |
| base.USDC → sol.USDC | $0.026 | $0.053 | $0.32 | $0.023 | 3.0 | 3.0 | no row | | | |
| bsc.USDC → base.USDC | $0.033 | $0.123 | $1.02 | $0.023 | 10.0 | 10.0 | no row | | | |
| bsc.USDC → eth.USDC | $0.046 | $0.140 | $1.04 | $0.036 | 10.0 | 10.0 | $0.064 + 9.9 | +0.028 | +0.024 | +0.02 |
| bsc.USDC → eth.USDT | $0.039 | $0.120 | $0.85 | $0.031 | 8.2 | 11.0 | $0.061 + 3.9 | +0.026 | -0.020 | -0.40 |
| bsc.USDC → sol.USDC | $0.035 | $0.145 | $1.22 | $0.023 | 12.0 | 12.0 | $0.022 + 12.0 | -0.001 | -0.003 | -0.00 |
| bsc.USDC → sol.USDT | $0.033 | $0.122 | $1.04 | $0.022 | 10.2 | 13.0 | $0.022 + 5.9 | -0.005 | -0.040 | -0.43 |
| bsc.USDT → base.USDC | $0.039 | $0.186 | $1.66 | $0.023 | 16.4 | 11.0 | no row | | | |
| bsc.USDT → eth.USDC | $0.050 | $0.203 | $1.67 | $0.034 | 16.4 | 11.0 | $0.060 + 20.2 | +0.030 | +0.059 | +0.41 |
| bsc.USDT → eth.USDT | $0.041 | $0.140 | $1.03 | $0.031 | 10.0 | 10.0 | $0.057 + 10.0 | +0.026 | +0.017 | +0.03 |
| bsc.USDT → sol.USDC | $0.042 | $0.207 | $1.82 | $0.024 | 18.0 | 13.0 | $0.022 + 22.2 | +0.002 | +0.038 | +0.42 |
| bsc.USDT → sol.USDT | $0.034 | $0.142 | $1.22 | $0.022 | 12.0 | 12.0 | $0.022 + 12.0 | -0.001 | -0.000 | -0.00 |
| eth.USDC → base.USDC | $0.041 | $0.051 | $0.14 | $0.040 | 1.0 | 1.0 | no row | | | |
| eth.USDC → bsc.USDC | $0.044 | $0.110 | $0.74 | $0.037 | 7.0 | 7.0 | $0.066 + 7.1 | +0.029 | +0.026 | +0.03 |
| eth.USDC → bsc.USDT | $0.043 | $0.091 | $0.56 | $0.037 | 5.2 | 8.0 | $0.065 + 1.0 | +0.023 | -0.016 | -0.40 |
| eth.USDC → sol.USDC | $0.039 | $0.072 | $0.34 | $0.036 | 3.0 | 3.0 | $0.064 + 3.0 | +0.028 | +0.022 | +0.03 |
| eth.USDC → sol.USDT | $0.036 | $0.051 | $0.16 | $0.035 | 1.2 | 4.0 | $0.064 + 0.0 | +0.028 | +0.013 | -0.09 |
| eth.USDT → bsc.USDC | $0.037 | $0.162 | $1.32 | $0.024 | 13.0 | 8.0 | $0.064 + 17.3 | +0.044 | +0.075 | +0.47 |
| eth.USDT → bsc.USDT | $0.031 | $0.101 | $0.73 | $0.024 | 7.0 | 7.0 | $0.069 + 7.0 | +0.045 | +0.039 | +0.04 |
| eth.USDT → sol.USDC | $0.034 | $0.123 | $0.92 | $0.025 | 9.0 | 4.0 | $0.064 + 13.3 | +0.044 | +0.074 | +0.47 |
| eth.USDT → sol.USDT | $0.026 | $0.059 | $0.33 | $0.023 | 3.0 | 3.0 | $0.064 + 3.0 | +0.042 | +0.035 | +0.04 |
| sol.USDC → base.USDC | $0.024 | $0.044 | $0.25 | $0.021 | 2.2 | 2.2 | no row | | | |
| sol.USDC → bsc.USDC | $0.030 | $0.105 | $0.85 | $0.022 | 8.2 | 8.2 | $0.022 + 8.3 | -0.001 | -0.001 | +0.00 |
| sol.USDC → bsc.USDT | $0.029 | $0.084 | $0.67 | $0.022 | 6.4 | 9.2 | $0.021 + 2.2 | -0.005 | -0.041 | -0.43 |
| sol.USDC → eth.USDC | $0.033 | $0.046 | $0.12 | $0.032 | 0.8 | 0.8 | $0.060 + 0.9 | +0.028 | +0.023 | +0.03 |
| sol.USDC → eth.USDT | $0.029 | $0.025 | $-0.07 | $0.030 | -1.0 | 1.8 | $0.058 + 0.0 | +0.029 | +0.032 | +0.13 |
| sol.USDT → bsc.USDC | $0.039 | $0.194 | $1.72 | $0.022 | 17.0 | 12.0 | $0.023 + 21.2 | +0.005 | +0.041 | +0.43 |
| sol.USDT → bsc.USDT | $0.033 | $0.132 | $1.12 | $0.022 | 11.0 | 11.0 | $0.023 + 11.0 | +0.001 | +0.001 | +0.00 |
| sol.USDT → eth.USDC | $0.043 | $0.150 | $1.17 | $0.032 | 11.4 | 6.0 | $0.061 + 15.2 | +0.033 | +0.063 | +0.41 |
| sol.USDT → eth.USDT | $0.035 | $0.089 | $0.53 | $0.030 | 5.0 | 5.0 | $0.059 + 5.0 | +0.029 | +0.020 | +0.02 |

Which rows of `lane-routes.ts` are wrong, and by how much:

- **Every row that touches Ethereum: the fixed part is too high by $0.024 to $0.045** (model $0.058 to $0.069, measured $0.023
  to $0.037), because gas was 0.07 gwei, not 0.25. At $10 the model says 0.58 to 0.81% where the quote says 0.26 to 0.50%; the
  smallest transfer to Ethereum within 0.5% is $6.5 to $7.8 today, the model says $12 to $13. The fixed part of rows between Solana and BNB is
  right to $0.002.
- **The eight USDT → USDC rows: the share is too high by 4.1 to 4.3 bps** ($0.41 to $0.47 at $1,000). USDT → USDC cost 5 bps
  over Relay's service on 12-24, against 9 to 10 on 12-17.
- **The eight USDC → USDT rows: the share is too low by 4.2 to 4.3 bps** ($0.40 to $0.43 at $1,000): the model still holds the
  7 bps gain of 12-17, the quote gave 2.8. `solana.USDC>ethereum.USDT` is the one row still better than the model (a gain of
  1 bps, kept at 0).
- **The eight same-coin rows: the share is right to 0.1 bps.** Relay's service fee per route did not move in a week, to the
  hundredth of a basis point: Ethereum → BNB 7, BNB → Ethereum 10, BNB → Solana 12, Solana → BNB 11 (USDT) and 8.25 (USDC),
  Ethereum → Solana 3, Solana → Ethereum 5 (USDT) and 0.8 (USDC). Another coin on arrival adds 1 bps (the documented 0.01%).
  It is a price list, and it can sit in the model as one.
- **The line is right**: the $100 quote lies within $0.009 of the line through $10 and $1,000 on every pair.
- **Base** (no row yet): fixed $0.021 to $0.040, service 0.8 bps to Ethereum, 3 to Solana, 7 to BNB; into Base 1.0 from
  Ethereum, 2.25 from Solana, 10 from BNB. Moving $10 between Base and Solana costs $0.024 to $0.026.

Two things the run showed besides prices:

- Relay simulates the fill when it quotes. Quotes that would pay USDC to the public address the 12-17 run used
  (`0x28C6…1d60`) on Ethereum or Base were refused with `DESTINATION_TX_FAILED`, "Blacklistable: account is blacklisted";
  the same 27 quotes passed with another public address as recipient. Only the recipient differs in those rows.
- Relay's own origin-gas figure is not a measure: for Ethereum USDT it gave $0.003 to $0.008 where USDC in the same minutes
  gave $0.015 to $0.019 (the USDT deposit carried no gas limit). The engine already counts the larger of Relay's figure and
  its own (`engine/lane-gas.ts`); the model should take the driver's figure too.

What the owner of the first table pays with this fit (same arithmetic, basket 60/20/20): $20 a week $0.13 to $0.28 a month;
$100 a week $0.30 to $0.86; $1,000 a month $0.20 to $1.46. **The verdict does not change.**

### Read directly on 2026-12-24, replacing the summaries below

| Item | What the page or API says | Was |
|---|---|---|
| Relay fees (docs.relay.link/references/api/api_core_concepts/fees) | $0.02 flat, always; destination gas always; platform fee 0% token bridge, 0.01% stablecoin swap, 0.06% major, 0.15% minor; "solver cross-chain rebalancing fees" are a named swap cost | confirmed; the 7 to 12 bps on BNB pairs is that rebalancing fee |
| Relay `/quote/v2` (migration guide) | deprecated 2026-11-25; keyless calls throttled from 2026-12-11; rate cut in stages from 2027-01-09; retired 2027-02-23 with `/quote`, `/price` and the old status endpoints | confirmed |
| Relay limits (api-keys page) | `/quote` 50 requests a minute per app by default; `/quote/v3` without a key or token answers 401 `UNAUTHORIZED_QUOTE` | confirmed |
| Relay changelog, 2026-12-14 newest entry | no fee change in November or December; `POST /currencies/v2` now labels `isStablecoin` and `rwa` (stock, etf, commodity, issuer) | new |
| Relay `/chains` | all pins of `chains/relay/contracts.ts` equal today's answer (depository, both routers, Solana program and vault, every solver of the three chains). Base, Arbitrum and Robinhood Chain use the same depository and routers. Robinhood Chain carries **USDG only** | Robinhood's USDG was "unconfirmed" |
| CCTP chain table (developers.circle.com/cctp/concepts/supported-chains-and-domains) | "BNB Smart Chain (USYC only)", domain 17, no forwarding, no upfront fees; the fee API answers "Invalid source/destination domain id" for 0→17 and 5→17. Solana: standard, fast, forwarding destination, no upfront fees. No Robinhood Chain | confirmed |
| CCTP fees (fee API, live) | standard 0 everywhere; fast 1 bps from Ethereum and from Solana, 1.3 from Base, 1.4 from Arbitrum | confirmed |
| CCTP times (finality page) | standard: Ethereum, Base, Arbitrum about 15 to 19 minutes, Solana about 17 s; fast: Ethereum about 20 s, Base and Arbitrum about 8 s, Solana under a second | the model's 25 s from Solana is close |
| Forwarding service (page and fee API, live) | service fee $0.05 on our routes ($0.20 to $1.20 is HyperCore only). Whole forwarding fee now: to Solana $0.072, $0.118 with the recipient's token account made; to Base $0.053; **to Ethereum $0.49 to $0.88** | the third-party $0.20 / $0.50 / $1.20 was HyperCore's |
| CCTP on Solana, rent | Circle's V2 page: the `MessageSent` account is created by the sender and "there is a 5 day window" before `reclaim_event_account`. No amount on the page. A 428-byte account is rent-exempt at **0.0014317 SOL** today (`getMinimumBalanceForRentExemption`, mainnet): $0.09 at SOL $61. The 428 bytes are the message's 376 plus the account's header, by our own count, not Circle's figure | "0.003 to 0.004 SOL" was stale |
| Gateway | Circle's table: no BNB Smart Chain; USDC 0.5 bps; the per-chain gas fee is served only by an API that needs a burn intent, not read | the $1.00 / $0.15 figures stay SECONDARY |

What this changes below: CCTP from Solana locks about $0.09 for five days, not $0.25, so without a reclaim it loses to Relay
below about $1,000 a transfer (not $3,000); having Circle mint on Ethereum for us costs $0.49 or more, eight times our own
mint, so the forwarding service is of no use toward Ethereum and of little toward Solana ($0.07 against a Solana
transaction's fraction of a cent). CCTP's saving stays $0.02 to $0.18 a month.

## What Relay costs today, taken apart

The fit in `lane-routes.ts` is one fixed part and one share per pair. The recorded quotes split further, and the split matters
for what a competitor could win (MEASURED, 2026-12-17; `relayerUsd` and `originGasUsd` of the fixture):

| Part | Size | What it is |
|---|---|---|
| Flat fee | $0.02 | Relay's execution fee (DOCUMENTED: docs.relay.link/references/api/api_core_concepts/fees) |
| Origin gas, ours | Ethereum $0.044 to $0.050 (approval + deposit); BNB $0.0015 to $0.0019; Solana $0.0001 to $0.002 | paid by the wallet |
| Destination gas, the solver's | to Ethereum about $0.035 to $0.04; to BNB or Solana under $0.01 | inside the relayer fee |
| Share, same coin | Ethereum ↔ Solana 0.9 to 5 bps; Ethereum ↔ BNB 7 to 10 bps; Solana ↔ BNB 8 to 12 bps | Relay's liquidity (rebalancing) cost; **not zero** |
| Share, other coin | + 1 bps | the documented 0.01% stablecoin-swap fee |
| Price between the coins | −7 to +10 bps that day, −11 bps on 12-18 for USDC → BNB USDT | market, no bridge avoids it |

Same-coin share, from the slope of `relayerUsd` between $10 and $1,000:

| From → to | USDT | USDC |
|---|---|---|
| Ethereum → Solana | 3.0 bps | 3.0 bps |
| Solana → Ethereum | 5.0 | 0.9 |
| Ethereum → BNB | 7.0 | 7.0 |
| BNB → Ethereum | 10.0 | 9.9 |
| Solana → BNB | 11.0 | 8.3 |
| BNB → Solana | 12.0 | 12.0 |

So the comment in `packages/shared/src/lane-routes.ts:28` and the line in `docs/CHAIN_LANES.md` ("the share is mostly the price
between the coins, not a fee: same-token bridging has none") are wrong for BNB Smart Chain: 7 to 12 bps of the share on its
pairs is Relay's own charge. It is the only place a competitor has room, and only at $1,000.

Is the straight line right? Three pairs were recorded at $100 on 2026-12-18 and can be held against the fit:

| Pair, $100 | Recorded cost | Model | Off by |
|---|---|---|---|
| Ethereum USDC → Solana USDC | $0.090 | $0.094 | −5% |
| BNB USDT → Ethereum USDT | $0.147 | $0.157 | −6% |
| Solana USDC → BNB USDT | −$0.002 | $0.043 | the USDT discount grew from 7 to 11 bps in a day |

The line holds; what moves is the price between the coins and, far more, Ethereum gas (below).

## The providers

Fees for $5 to $1,000 moves. "Verify" is Money rule 4: can the engine check every field of what it signs against what it asked.

| Provider | Pairs of ours | Fixed | Share | Time | Key | Who holds the money in between | Verify | Not filled |
|---|---|---|---|---|---|---|---|---|
| **Relay** (built) | all six coins, all three chains; Base, Arbitrum; Robinhood Chain listed | $0.02 + gas both sides: $0.02 to $0.07 | 1 to 12 bps same coin, +1 bps other coin | 1 to 5 s fill | **v3: required**; v2 keyless ends 2027-02-23 | Relay's solver (deposit first, fill after) | **yes, built**: order id is a hash of the whole order (`chains/relay/order.ts`) | refund to the sender, built |
| **Circle CCTP V2** (EVM built, Solana plan-only) | USDC Ethereum ↔ Solana; Base, Arbitrum. **Not BNB**: domain 17 is USYC only, "USDC: supported on all CCTP domains except BNB Smart Chain" (DOCUMENTED, still so on 12-24) | gas of burn and of our own mint; on Solana **also about 0.003 to 0.004 SOL rent locked 5 days per burn** (SECONDARY) | standard 0; fast 1 bps from Ethereum or Solana, 1.3 Base, 1.4 Arbitrum (SECONDARY, 2026-11-27 snapshot of Circle's fee API) | from Ethereum 15 to 19 min standard, ~20 s fast; from Solana ~25 s | none | nobody: burn, Circle attests, mint | **best there is**, built for EVM: every byte of the message (`chains/cctp/message.ts`) | cannot happen: a burn is minted whenever anyone relays it |
| CCTP forwarding service | as CCTP; Solana is a destination, **not a source for upfront fees** (DOCUMENTED) | Circle mints for us: $0.05 service + destination gas (DOCUMENTED); third parties quote $0.20 most chains, $0.50 Solana, $1.20 Ethereum (SECONDARY, conflicting) | as CCTP | as CCTP | none | Circle relays | yes, a known hook (`cctp-forward`, SECONDARY); today the engine requires an empty hook | — |
| Circle Gateway | USDC; Ethereum, Solana, Base, Arbitrum and 9 more; **no BNB** (SECONDARY) | **per source chain: $1.00 Ethereum, $0.15 Solana, $0.01 Base and Arbitrum** | 0.5 bps | seconds once the balance is deposited | none | Circle's Gateway Wallet contract holds a pre-deposited balance; leaving without Circle takes 7 days | a signed burn intent; a new flow | — |
| USDT0 / LayerZero | USDT Ethereum ↔ others; **BNB is not a USDT0 chain**; Solana contested between sources (SECONDARY) | LayerZero message gas | legacy mesh 0.03% (SECONDARY, the 12-17 source) | minutes | none | lock on Ethereum, mint elsewhere | OFT `send` is readable (MEMORY) | — |
| Stargate | USDT and USDC pools on Ethereum, BNB and others; Solana in V2 unclear (SECONDARY) | LayerZero gas | about 6 bps (SECONDARY) | 1 to 3 min | none | pools | readable (MEMORY) | — |
| Across | USDC, USDT0; 22 to 26 chains with **BNB and Solana** on the Swap API; day-one route to Robinhood Chain (DOCUMENTED) | NOT FOUND for our pairs | about 1 bps on L2 examples (SECONDARY); Solana and BNB NOT FOUND | ~2 s | **API key and an integrator id required in production** (DOCUMENTED) | relayers, repaid from a hub pool on Ethereum | a SpokePool deposit names every field (MEMORY); the Swap API may wrap it | refund on the origin chain after the fill deadline (MEMORY). 2026-07-17 relayer incident, about $4.5M of relayer capital (Across post-mortem; not read in full) |
| deBridge DLN | both coins, all three chains | **flat 0.001 ETH, 0.005 BNB, 0.015 SOL** (this repo, 12-17; ETH and SOL confirmed by SECONDARY 12-2026; ETH was $1,523 on 12-23, so $1.5 from Ethereum) | 4 bps + about 4 bps taker margin | seconds | none (MEMORY) | a solver | the order struct is in the calldata (MEMORY) | **we must cancel on the destination chain ourselves** (MEMORY): gas there, an active step |
| Mayan (Swift, MCTP) | 14 chains incl. Solana, Ethereum, BNB, Base, Arbitrum (DOCUMENTED) | a relayer fee per quote: $0.012 seen on Base (SECONDARY); small amounts "decided by flat costs" | Swift: no protocol fee, read `protocolBps` from the quote; older copies say 3 bps (conflicting) | seconds (Swift); CCTP times (MCTP) | NOT FOUND | a solver auction on Solana (Swift) | order parameters in the calldata, through Mayan's forwarder (MEMORY) | refund after the deadline, less a refund fee (MEMORY) |
| Jupiter Bridge | beta since 2026-10-27; an aggregator over Across, Mayan, Relay, CCTP, NEAR Intents, Layerswap, LI.FI Intents, GUM (jup.ag/bridge, SECONDARY) | the underlying route's | no Jupiter fee "at the moment" | — | **no developer API found** | the underlying provider | — | — |
| Wormhole (NTT, Settlement) | NTT moves an issuer's own token; USDT and USDC are not NTT tokens on our chains; fees NOT FOUND | | | | | guardians | | |
| LI.FI | aggregator, 60+ chains, Robinhood Chain (SECONDARY) | underlying | underlying; a default 0.25% fee is quoted by one source (SECONDARY, unclear whom it applies to) | — | optional, 100 to 200 requests a minute with one | the underlying bridge **and** LI.FI's diamond contract | **poor**: nested calldata for whichever bridge it picked | the underlying bridge's |
| Bungee (Socket) | aggregator | underlying, "no markup" (SECONDARY) | | | NOT FOUND | as LI.FI | poor, same reason | |
| 1inch Fusion+ | 18 chains incl. Solana, BNB, Ethereum (SECONDARY) | resolvers pay gas on both chains | inside the auction price | minutes (hash-time locks) | **required** | escrows on both chains; no solver holds it unlocked | a signed order, not a transaction: a new kind of signature for this engine | the escrow times out and returns it |
| NEAR Intents | via deposit addresses | NOT FOUND | | | | an address the API names | **no**: the address cannot be bound to our recipient | |

Relay's two options the task named:

- **Deposit addresses** (open or strict; DOCUMENTED: docs.relay.link/features/deposit-addresses). The wallet makes a plain token
  transfer to an address Relay names, one transaction, no approval. It saves the approval's gas (under $0.03 on Ethereum at this
  month's gas) and removes the one check that binds the money to our recipient: nothing on-chain ties that address to the order.
  The adapter refuses them (`chains/relay/schema.ts:135`). **Keep refusing.**
- **Fee sponsorship** (`depositFeePayer`, `subsidizationBps`, `maxSubsidizationAmount`; DOCUMENTED): an integrator pays its
  users' fees from its own balance. A self-hosted owner would sponsor himself. No use. Refused already (`schema.ts:114`).

## What an owner pays, and what a second route could save

`previewLanes`' arithmetic on the fitted model, limit 0.5%, each share batched to the smallest transfer that fits, Solana buys with
USDC, BNB with USDT, Ethereum with USDC. Script: this document's numbers reproduce with the model as it is on 2026-12-24.

| Owner, basket 60% Solana / 20% BNB / 20% Ethereum | Lands as | Moves a month | Relay costs a month | Of which fixed | Of which share |
|---|---|---|---|---|---|
| $20 a week | Solana USDC | $35 | **$0.12** | $0.11 | $0.01 |
| | Solana USDT | $35 | $0.15 | $0.10 | $0.05 |
| | BNB USDT | $70 | $0.28 | $0.14 | $0.14 |
| | Ethereum USDC | $70 | $0.23 | $0.21 | $0.02 |
| $100 a week | Solana USDC | $174 | **$0.38** | $0.35 | $0.03 |
| | Solana USDT | $174 | $0.59 | $0.36 | $0.23 |
| | BNB USDT | $348 | $0.95 | $0.23 | $0.72 |
| | Ethereum USDC | $348 | $0.65 | $0.56 | $0.09 |
| $1,000 a month | Solana USDC | $400 | **$0.14** | $0.08 | $0.06 |
| | Solana USDT | $400 | $0.61 | $0.08 | $0.52 |
| | BNB USDT | $800 | $1.75 | $0.08 | $1.66 |
| | Ethereum USDC | $800 | $0.33 | $0.13 | $0.20 |

A basket of one third on each chain costs $0.18 to $1.46 a month by the same arithmetic.

What each candidate could take off those sums (ESTIMATED from the table above):

| Addition | Where it helps | Saving a month | Against it |
|---|---|---|---|
| CCTP, Solana legs (phase 5) | USDC Ethereum → Solana: Relay's 3 bps; Solana → Ethereum: 0.9 bps | $0.02 ($20 a week) to **$0.18** ($1,000 a month landing on Ethereum) | 16 minutes from Ethereum; our own mint transaction; each Solana burn locks about $0.25 of rent for 5 days and needs a reclaim step, or it costs more than Relay |
| A cheaper BNB route (Across, Mayan) | Relay's 7 to 12 bps on BNB pairs | ceiling **$0.9** ($1,000 a month landing on BNB as USDT: half of the $1.66 share is the coin price, not Relay); their BNB fees were NOT FOUND, so the real figure is lower and may be zero | a key and integrator id (Across); a new set of pinned contracts and checks; a second solver to trust |
| deBridge | nothing below several thousand dollars a transfer: 8 bps and a flat $1.5 or more, against Relay's 1 to 12 bps and $0.06 | $0 | |
| Gateway | nothing: $0.15 per move from Solana is 0.75% of $20 | $0 | holds a balance outside the strategy's wallets |
| USDT0, Stargate | no BNB (USDT0) or dearer than Relay (Stargate, 6 bps) | $0 | |
| Aggregators (LI.FI, Bungee, Jupiter Bridge) | the same routes behind one more contract | $0 | cannot be verified field by field |

The largest saving on the table needs no bridge: **which coin and chain the owner deposits**. $1,000 a month into the same basket
costs $1.75 as BNB USDT and $0.14 as Solana USDC. The panel already names the cheapest chain to deposit on; naming the coin too
is worth more than any route here (proposal 4).

At $5 nothing moves on any provider: every route's fixed part ($0.02 at least) is over 0.5% of $4. Batching, which is built, is
the only answer at that size, and it is the right one.

## Resilience: what a second route would really buy

When Relay cannot be used, lane transfers wait, local buys go on, no money is at risk (`docs/CHAIN_LANES.md`, "Risks"). The cost
is time, for a DCA engine. Three ways it can happen:

| Event | How likely | What it costs | Cheapest cover |
|---|---|---|---|
| **No key after 2027-02-23** (`/quote/v2` retired; rate cut in stages from **2027-01-09**; DOCUMENTED on Relay's API-keys page and confirmed by three integrators' migration pull requests) | certain without action | every transfer between chains stops for good | the owner's free key, before 2027-01-09. Default limit 50 quotes a minute per app, two keys per app (DOCUMENTED); the client's one quote per 1.3 s (`chains/relay/client.ts:36`) stays under it |
| Relay outage, or a solver address not yet pinned | occasional | hours of waiting | none needed |
| Relay changes fees or drops a pair | possible; no fee change found in the changelog for November or December 2026 | the model is stale; quotes over the limit wait | the gas-aware model (proposal 2) and the split deposit |

The key ties every quote of this installation to an account at Relay. If the owner will not have that, the only keyless,
solver-free route is CCTP, and it does not reach BNB Smart Chain. For BNB the fallback that always works is the one the panel
already shows: send each chain's share to its own address ("split deposit"), which costs nothing.

So, as resilience: **CCTP's Solana legs are the only second route with a case** (no key, no solver, the strongest checks, and
the same adapter covers Base and Arbitrum the day they are enabled). It is not urgent and it does not pay for itself.

## Future chains

| Chain | Coins | Relay | CCTP | Note |
|---|---|---|---|---|
| Base | native USDC | yes | yes; fast 1.3 bps | the EVM CCTP adapter needs one row in `chains/cctp/config.ts` |
| Arbitrum | native USDC; its USDT is USDT0 (MEMORY) | yes | yes; fast 1.4 bps | check which USDT address `CHAIN_STABLES` would pin |
| Robinhood Chain (Arbitrum Orbit, id 4663, live since 2026-07-01, gas in ETH; SECONDARY) | **USDG** (Paxos) is its dollar; USDC sent through Across arrives as USDG | listed, ETH routes certain, USDG unconfirmed | NOT FOUND | **owner decision**: Money rule 3 moves only USDT and USDC between chains. A lane there needs USDG named in the rule (a new ADR), or stays out. Across is the documented day-one route; the canonical bridge takes 10 minutes in and 7 days out |

## The model in `lane-routes.ts`: still right?

For deciding *when to ask*, yes on the day it was measured. Four things to fix, by weight:

1. **Ethereum's fixed part is a gas price, frozen.** The fit holds about $0.38 per million gas (`lane-routes.ts:66`). Ethereum's
   base fee read 0.09 gwei on 12-22 and 0.41 gwei on 12-23 with ETH at $1,523 (SECONDARY: two gas trackers), so $0.14 to $0.62
   per million in two days; it was 8 gwei on 12-04 (this repo), 30 times the fit. The model then shows a minimum transfer of $13
   to Ethereum when the true one is about $17 (0.41 gwei) or about $270 (8 gwei), and the funder asks for a quote every 10 minutes that cannot pass. Nothing is
   lost (the quote decides), but the panel's "moves at $X" is wrong and placement's funding cost of an Ethereum token is too low.
   Fix: make the fixed part a sum the server can scale, `flat $0.02 + origin gas(chain) + destination gas(chain)`, with the gas
   parts taken from the driver's own estimate (`engine/lane-gas.ts` already reads it for the funder) and the 12-17 figures as the
   default when no estimate is at hand. Six gas numbers and twelve shares in place of thirty opaque fits.
2. **The share mixes a stable part and a daily one.** Relay's same-coin charge per chain pair (table above) is structural; the
   price between USDT and USDC moved 4 bps between 12-17 and 12-18. Keep the first in the table; take the second from the
   engine's own verified quotes (an average per coin pair, with its date) or leave it at the measured value and say so. The
   clamp of a negative share to 0 is right and stays.
3. **The CCTP rows leave out Solana's rent.** `solana.USDC>ethereum.USDC` is $0.06 fixed (`lane-routes.ts:71`); a burn on Solana
   also locks an event account's rent, about 0.003 to 0.004 SOL (SECONDARY: Circle's V1 page gives 0.00295 SOL, V2 integrators
   0.003 to 0.004), returned only by `reclaim_event_account` after 432,000 s. Until phase 5 builds the reclaim, the honest
   fixed part is about $0.30 at SOL $72, which makes Relay cheaper below about $3,000. The rows are plan-only, but placement
   prices with them (next point).
4. **Two things in the code around the model:**
   - `apps/server/src/engine/placement.ts:315` calls `laneRoutes(enabled)` without `LANE_RUNNABLE`. Every route between chains is
     then `executable: false`, so line 318 always adds "Moving money between chains is priced, not run by this engine yet", which
     stopped being true with phase 4; and `fundingPctOf` (`packages/shared/src/placement.ts:649`) prices with the plan-only CCTP
     rows too. The three other callers pass `LANE_RUNNABLE` (`lane-waits.ts:278`, `strategy-view.ts:133`, `routes-crosschain.ts:85`).
   - The header of `lane-routes.ts` says the fit is over quotes at $2, $10, $100 and $1,000 (line 11); the fixture and line 27
     say $10 and $1,000.

A re-measurement script (the 60 quotes, the fit, the table of `CHAIN_LANES.md`) run at each release would replace the hand-made
table; it needs the network this container lacks, and a key after February.

## Proposals, ranked

| # | What | Gain | Files | Risk to money | Size | Owner decision |
|---|---|---|---|---|---|---|
| 1 | Relay key before 2027-01-09; record real `/quote/v3` answers as fixtures in place of the derived ones | transfers between chains keep working after 2027-02-23 | none (Settings); `apps/server/test/fixtures/relay-v3/` | none | S | the owner's action, not a rule |
| 2 | Route model follows gas: additive fixed part, Ethereum's scaled by the live fee; fix the two comments and the `CHAIN_LANES.md` sentence | right "moves at $X" and placement cost whenever Ethereum gas is not 0.25 gwei; fewer quotes that cannot pass | `packages/shared/src/lane-routes.ts`, its callers, `docs/CHAIN_LANES.md` | none: the model never sets an amount | M | no |
| 3 | `placement.ts:315`: pass `LANE_RUNNABLE` | the stale note goes; placement stops pricing with a route that cannot run | `apps/server/src/engine/placement.ts`, one test | none | S | no |
| 4 | Deposit advice names the coin as well as the chain | up to $1.60 a month at $1,000 a month ($1.75 as BNB USDT against $0.14 as Solana USDC); more than any route | the strategy configurator, `previewLanes` already has the numbers | none | S | no |
| 5 | CCTP Solana legs (phase 5), with the rent reclaim, as the keyless second route for USDC Ethereum ↔ Solana | resilience; $0.02 to $0.18 a month | `chains/cctp/`, `engine/bridge-cctp.ts`, Solana driver | new signing path on Solana: the usual checks, and locked rent to account for | L | no (already planned); its priority is the owner's |
| — | Across, Mayan, deBridge, Gateway, USDT0, Stargate, aggregators, deposit addresses, sponsorship | none at these sizes | | each adds contracts to pin and someone to trust | | not proposed |

## Not verified

- Every provider page: read through search summaries only. Relay's fee page, changelog and migration guide, Circle's chain table,
  fee API and forwarding fee table should be read directly once the hosts are reachable.
- No fresh Relay quote: the costs are those of 12-17 and 12-18.
- Across, Mayan and Stargate fees for Solana and BNB pairs at small sizes; whether Mayan's API needs a key; BNB's price.
- CCTP V2 on Solana: the rent of the used-nonce account on the receiving side, and Circle's own figure for the event account.
- Whether CCTP or Relay carries USDG to Robinhood Chain.
- The unconfirmed claim of a June 2026 exploit touching Relay (one marketing blog, flagged as unverified by the page citing it).

## Sources

All through web search on 2026-12-24 unless marked.

- Relay: fees https://docs.relay.link/references/api/api_core_concepts/fees ; keys and limits https://docs.relay.link/references/api/api-keys ;
  changelog https://docs.relay.link/changelog ; deposit addresses https://docs.relay.link/features/deposit-addresses ; sponsorship
  https://docs.relay.link/features/fee-sponsorship ; the v2 dates as integrators read them https://github.com/shapeshift/web/pull/12920 ,
  https://github.com/ophis-fi/ophis/pull/1754 ; fee tiers as DefiLlama's adapter quotes them https://github.com/DefiLlama/dimension-adapters/pull/10379
- Circle: chains https://developers.circle.com/cctp/concepts/supported-chains-and-domains ; forwarding
  https://developers.circle.com/cctp/concepts/forwarding-service ; Gateway fees https://developers.circle.com/gateway/references/fees ;
  comparison https://developers.circle.com/crosschain-fees ; fast fees snapshot https://stablecoininsider.org/how-to-choose-cctp-fast-vs-standard-transfer/ ;
  Solana rent https://developers.circle.com/cctp/v1/solana-programs , https://github.com/nero-sensei/cctp-reclaim ;
  forwarding figures (third party) https://www.etherwavelabs.com/blog/circle-cctp-usdc-bridge-hyperliquid-deposit-withdraw
- Across: https://docs.across.to/reference/supported-chains , https://docs.across.to/introduction/swap-api ,
  https://across.to/blog/bridge-to-robinhood-chain-with-across , incident https://x.com/AcrossProtocol/article/2080722320814121237
- deBridge: https://docs.debridge.com/home/resources/faq ; Mayan: https://docs.mayan.finance/integration/referral ,
  https://www.rift.trade/articles/relay-vs-mayan
- USDT0: https://rampnetwork.com/blog/what-is-usdt0 , https://eco.com/support/en/articles/15192015-what-is-usdt0-tether-s-omnichain-stablecoin-explained-2026
- Stargate: https://solanacompass.com/projects/stargate ; Jupiter Bridge: https://jup.ag/bridge ,
  https://solanacompass.com/news/jupiter-bridge-launches-in-beta-comparing-five-bridge-providers-for-transfers-in-and-out-of-solana
- LI.FI: https://docs.li.fi/api-reference/rate-limits ; 1inch: https://business.1inch.com/portal/documentation/apis/swap/cross-chain-swap/introduction
- Robinhood Chain: https://blofin.com/en/academy/education/robinhood/how-to-bridge-to-robinhood-chain , https://docs.superbridge.app/overview/supported-chains
- Gas and prices: https://chaingate.dev/gas-tracker/ethereum (0.09 gwei, 12-22), https://chainscorelabs.com/fees/ethereum (0.411 gwei, ETH $1,523, 12-23)
- This repo: `apps/server/test/fixtures/relay-quotes-2026-12-17.jsonl`, `apps/server/test/fixtures/relay/*.json` (recorded 2026-12-18),
  `docs/CHAIN_LANES.md`, `docs/CROSS_CHAIN.md`.
