# Liquidity and providers: buying tokenized stocks that no pool holds

Status: proposal of 2026-12-28, written against `1a508d7`. **Phase 1 is built** (CoW Protocol's price, read-only; section 9). Everything after it
waits for the owner: ADR [0031](../adr/0031-what-a-quote-may-decide.md), [0032](../adr/0032-stocks-only-a-market-maker-fills.md) and
[0033](../adr/0033-orders-signed-off-chain.md), all *proposed*. The rules in `AGENTS.md` are unchanged.

Marks: **measured** (read live on 2026-12-28, nothing signed; [the note](../research/2026-12-28-stock-routes.md)), **documented** (a source says so), **code** (read
in this repository), **inferred**. The measurements are from 11:20 to 11:45 UTC, before the US session; no figure here was taken with it open.

## 1. The problem, and what changed

Issuers list over a thousand tokens each. Few have a pool worth buying in. The earlier conclusion was "2 to 3% are usable"
(`docs/PROVIDERS.md`, 2026-12-14, Jupiter Metis). That is still true of **pools**, and no longer true of the **market**:

| A random 50 of 1,153 US xStocks, $100 (measured) | Quoted | Within 3% of the share |
|---|---|---|
| pools: Jupiter Metis | 6 | 3 |
| pools: KyberSwap on Ethereum, BNB Chain | 14, 10 | 0, 0 |
| market makers, Solana: Jupiter's order venue | 44 | 20 |
| solvers, Ethereum: CoW Protocol | 50 | 24 |
| solvers, BNB Chain: CoW Protocol | 50 | 42 |

So most of these tokens can be **priced** by someone who holds no pool. What is priced is not yet what can be bought:

- **For a named wallet the market makers offer less.** At $10 they priced 28 of the 50 for nobody and built an order for a wallet for 13; another 12 first want the wallet's token account to exist.
  At $100 it was 45, 31 and 12.
- **CoW can't verify its own price** for any of 100 quotes of these tokens, though it verifies WETH and BTCB. On Ethereum such orders do settle: 65 buys in
  33.5 hours, nine of them xStocks, two of those of names no pool fills (NVDLx for $12, BRK.Bx for $30). On BNB Chain, in the 75 minutes a public node keeps: none.
- **The spread is the real cost outside the session**: a quarter of the priced names were more than 10% off the share.

The conclusion of this document: **the first gain is not a new venue but using the one we have** (section 7, phase 2). CoW comes second, and only where real
fills prove it.

## 2. How it works today (code)

| Concern | Where |
|---|---|
| Issuer: list, address, multiplier, halt | `tokens/providers/{xstocks,ondo,bstocks,backpack}.ts`, `tokens/catalog.ts` |
| Share price | `tokens/reference-prices.ts`, `catalog.stockReference` |
| Venues, Solana | `chains/solana/driver.ts` `quote()`: Metis, and `order-venue.ts` + `order-guard.ts` when `venues.jupiterOrder` is on |
| Venues, Ethereum and BNB Chain | `chains/evm/driver.ts` `quote()`: pinned routers, `uniswap-venue.ts`, `kyber-venue.ts`, each with a guard |
| Choice among venues | `chains/venue.ts` `chooseAmong`: the pinned route unless another pays a margin more |
| Prices nothing is bought at | `readOnlyQuotes()` of a driver, shown as `alternatives` by `engine/tradability.ts` |
| Where an asset is bought | `packages/shared/src/placement.ts` (rules), from stored measurements |
| A venue's smallest order | `MIN_BUYS` in `placement.ts`: one row, Ondo on Solana, $1; `engine/venue-minimum.ts` holds the money until it is reached (ADR 0013) |
| Checks before a buy | `engine/buy-checks.ts` |

What is good and stays: the guards read every byte before signing; a quote is asked again at the exact size; "the venue didn't answer" is kept apart from "no
liquidity"; the issuer's token and the chain are ranked by one pure function.

### What is wrong with it

1. **The engine calls a token unbuyable that its own venue fills.** With `venues.jupiterOrder` on, KMBx at $20 is measured `NO_BUY_ROUTE` (measured), while the same venue
   builds orders for a wallet from $10 on that pass `order-guard.ts`. A measurement names no wallet, the order venue builds nothing for nobody, and its price counts
   only for issuers in `MIN_BUYS`, which is Ondo alone (`orderMinimum`, `byOrderVenue`). So placement can never recommend a thin xStock.
2. **A venue's minimum is stored per issuer; in the market it is per token and per wallet.** Without a row for xStocks a $0.40 slice of KMBx is refused, set aside and tried
   again for ever instead of being saved up. One figure for the issuer would be wrong too: $5 is built for TSLAx, $10 for KMBx, $100 for WMSx.
3. **"Missing associated token account" is a dead end.** `order-venue.ts` reads it as a refusal. The way out exists for direct delivery (one own transaction opens the account, then the buy
   is quoted again: `requoteAfter`) and is not used here.
4. **A poolless stock can pass the price checks with no price at all.** `checkQuote` refuses an EVM venue's quote when there is no price of ours, but not Jupiter's; the
   premium check needs a share price, and `ANY_TIME_DEX`, the default, goes on without one. With the venue on, at a weekend, a quote paying half the share's worth passes (shown by calling
   the function with such a quote). A pool minimum refuses it, and the
   last-close guard does while a recent close is known; both are off by default. While the venue is off, which is the default, Metis has no route for these tokens and nothing happens. **Phase 2 must not start before this is closed.**
5. **What a venue is, is spread by name** over 13 to 16 source files each: settings, driver branches, `OFF_CHAIN_EVM_VENUES`, a regular expression for "is a market maker"
   (`placement.ts`), regular expressions over error texts for "market hours", panel names, capability notes. Each is right; nothing says they agree.
6. **Venues are treated as independent.** A refused venue is left out for 30 minutes and the next asked. Two venues that ask the same maker fail together (section 6).
7. **A price nothing is bought at was believed.** KyberSwap's price, 93% off the share, made a token "alternative route available". Fixed in phase 1.

## 3. Four things, kept apart

| | Says | Never says |
|---|---|---|
| **Issuer** | which tokens exist, their address on each chain, shares per token, halts, the share's price, what the issuer can do to a holder (freeze, pause) | that a token can be bought |
| **Token** (an issuer's token on one chain) | what is held | where it trades |
| **Venue** (Metis, Jupiter's orders, KyberSwap, CoW) | how a buy is made there: what is signed, who pays gas, whom it can pay, the smallest order | where the tokens come from |
| **Source** (a pool, a market maker, an issuer's primary market) | who really sells, and when they are open | – |

Today issuer and venue are mixed in `MIN_BUYS` and in "Ondo is bought through the order venue"; venue and source are mixed in "KyberSwap has market makers". The source
is the piece that is missing, and it is the one that explains prices, hours and failures.

**What an issuer's own primary market changes.** xStocks says its xChange, an atomic purchase at the issuer, is reachable through 1inch and CoW Swap on Ethereum and through aggregators on
Solana, during market hours ([xstocks.fi](https://xstocks.fi/news/introducing-xchange), read 2026-12-28; how one gets access to it directly is not said there). Whether
the prices above come from it is **not proven**: JupiterZ and CoW on Ethereum agree within a median 0.03 points on 42 tokens, down to the same 37.6% premium on CNAx, so they share
a source; but the Solana orders are plain fills by several market makers' own keys, and of 64 CoW settlements read, one minted tokens in its transaction. The likeliest reading (inferred): makers
that hold stock and price off the same primary quote. For the design it is enough that they fail together.

## 4. One description of a venue

Not a framework: a record of facts, one per venue, that replaces the scattered names as each phase needs a field. **Phase 1 introduces only the first distinction**
(`packages/shared/src/venues.ts`: a venue whose price is only read). The whole, as it should end up:

| Fact | Metis | Pinned routers | KyberSwap | Jupiter orders | CoW | Read by |
|---|---|---|---|---|---|---|
| Chains | Solana | Ethereum, BNB | Ethereum, BNB | Solana | Ethereum, BNB (Solana: alpha) | placement |
| Access | keyless | – | keyless | keyless | keyless | settings |
| Bought at | always | always | owner's switch | owner's switch | never (phase 1) | everything |
| What is signed | their transaction, guarded | our own | their transaction, guarded | their transaction, guarded | **a message we write** (phase 4) | executor |
| Who pays gas | wallet | wallet | wallet | the maker; rent sometimes | the solver, out of the input | fees |
| Can pay a recipient | SPL yes, xStocks no | yes | yes | not with our guard | yes (`receiver`) | delivery |
| Smallest order | none | gas | gas | per token and wallet, from $1 to $100 | about $10 on Ethereum, $1 to $5 on BNB | scheduler |
| Hours | any | any | any | the makers' | the makers' | scheduler |
| Its quote is | computed from pools | computed on chain | a price, then a transaction | a price, or a transaction for a wallet | a price, sometimes simulated by them | section 5 |
| Failure costs | the network fee | the network fee | the network fee | nothing | nothing | retry |
| Shares a source with | – | – | – | CoW Ethereum | Jupiter orders | fallback |

The rows are measured or documented in the research note and `docs/PROVIDERS.md`. A minimum in this record is a **starting guess**; the learned value (section 7) wins.

## 5. What a quote may decide

Rule 4 says liquidity is proven by an executable quote. "Executable" hides five different strengths, and the engine's mistakes above come from mixing them.
Proposed in ADR 0031:

| | Strength | Example | May decide |
|---|---|---|---|
| **Q0** | a price: nobody promised it to this wallet | CoW `verified: false`, JupiterZ without a taker, KyberSwap `/routes`, UniswapX | nothing. It is shown, labelled, and only when near our own price |
| **Q1** | computed from chain state by us | the pinned routers' quoters | that a market exists; placement |
| **Q2** | a transaction for this wallet and size that passed our guard | a JupiterZ order with a taker, a KyberSwap build | placement, a venue's minimum |
| **Q3** | the same, simulated by our node to pay at least the minimum | what the executor has before signing | a buy |
| **Q4** | a fill: the receipt | our own past buys | what the next quote of this venue is worth |

- A venue's own `verified` (CoW) is its word: it labels a Q0, it does not lift it.
- Q0 can never lower anything either: its silence is not "not measured", because nobody could have bought there.
- Metis counts as Q1 until a transaction is built, as today.
- Q4 does not exist yet. ADR 0003 names it as the next step ("comparing real fills with measured quotes"). For makers with last look it is the only real proof.

**Our own price is the judge of every strength.** For a stock: the share's price times shares per token. The numbers that make it essential: at $100, eleven of 44 priced names were more than 10%
off; CoW on BNB Chain answered 0.2% for TQQQx at $20 and 85% at $10 in the same minute.

## 6. Choosing a route

The order of ADR 0002 stays: the owner picks the asset and, if they like, the issuer; the engine picks the token's chain and the venue, and says why. **The engine never swaps one
issuer for another**; a basket item's `alternatives` are the owner's list.

```
candidates   the chosen issuer's token on every enabled chain, then the owner's listed alternatives
hard rules   verified address, not halted, native, money can reach the chain           (AGENTS.md 1, 2, 3, 6)
price        a current price of ours; none: only a route through pools may go on       (ADR 0032)
venues       each venue that can serve this buy: chain, size, hours, whom it must pay  (section 4)
proof        the strongest quote each has, at the buy's size                           (section 5)
cost         against our price: what arrives, after network fee, approval, forward,
             account rent if it is not returned, and moving the money
choose       the cheapest within the limits; the pinned route unless beaten by its margin
fall back    to the next one with ANOTHER source; the same source is not asked twice
```

**Cost is one number against one price.** Today's comparison is output against output with each venue's fees outside or inside its price (JupiterZ and CoW inside, routers
outside). Cost against our price treats them alike, and it is what the owner understands: "0.7% over the share price, all in".

**Correlated venues.** A source is a label on a venue per issuer, set from measurements, never guessed at run time. Two routes with the same source count as one: in the profile, in
"another venue would fill it", and in the retry. Measured on 42 tokens: the order venue and CoW on Ethereum are one source. CoW on BNB Chain is that source for about half of the tokens and something else for the
rest: 19 of 50 lay between 1.2 and 1.35% whatever the others asked, up to 37%.

**Sessions.** Hours belong to the source. A pool is always open; a maker is open when it quotes, which is wider than the exchange and dearer outside it. So: a token only makers fill is
bought in the regular session by default, and outside it only within the premium limit and with a current share price. Its measurement is taken in the session, and one from outside doesn't count against it.

## 7. Tiny buys

Buys start at about $0.20. The venues that reach thin names start at $1 (Ondo), $5 to $100 (JupiterZ, xStocks), about $10 (CoW on Ethereum) and $1 to $5 at a cost of 3 to 1.6% (CoW on BNB Chain). The network
cost explains Ethereum (about $0.09 a settlement) and not Solana, where a buy below the minimum simply gets no answer. Options:

| | Idle money | Who decides | Verdict |
|---|---|---|---|
| Each token saves up for its own order (ADR 0013, today for Ondo) | up to the sum of the minimums: ten names at $10 is $100 of a $5-a-week strategy | built | right for one or two such tokens |
| **The thin names of a basket save up together**, and the one owed most is bought when one order is full | at most one minimum | **the owner**: it changes ADR 0013's "never goes to another token" | **recommended**, off by default |
| Buy a liquid proxy meanwhile (an ETF, another issuer) | none | – | rejected: another instrument, two more trades |
| One order for several users | – | – | rejected: custody |
| Raise the deposit | – | the owner | the panel says from which amount a basket fills |

At $5 a week, ten thin names of 5% each and a $10 minimum: alone, each gets $0.25 a week and is first bought after 40 weeks. Together they get $2.50 a week and one of them is bought every fourth week;
all ten are held after 40 weeks too, but the money is at work from the fourth. The weights come out the same (the ledger of what each is owed exists: ADR 0016, 0024).

**The minimum is learned, not configured.** Per venue and token, from what the venue answered to *this* wallet: the smallest size built, the largest refused, each with its date.
A refused size is tried again after a day, one step up at once. A quote for nobody teaches nothing (Q0). The configured value is the first guess.

**The account first.** When the venue wants the wallet's token account to exist, the engine opens it with its own transaction, as direct delivery does, and only for a buy that is otherwise ready. The rent
(about $0.05) is a deposit it can take back (ADR 0026).

## 8. When something fails

| What | Today | Proposed |
|---|---|---|
| Maker declines a priced order (last look) | tried again on the schedule of ADR 0008 | the same; counted per source, and after three in a day its price is marked "often declined" |
| Venue down or limiting | "not measured", other venues go on | the same |
| **Venue refuses the wallet, the region or the token** | reads as an error text | its own status, `refused`: shown as it is, no retry by the same venue for a day, the next permitted route is tried. Nothing changes how the request looks to that venue |
| Share price missing | `ANY_TIME_DEX` buys on | makers only: wait (ADR 0032) |
| Both venues of one source fail | the second is asked for nothing | skipped, with the reason |
| Issuer halts, pauses, winds down | halted, money kept | the same |

### What the owner sees

One line per token, in this order, nothing else at first sight:

| State | Line |
|---|---|
| a pool fills it | "Buys at any size · 0.1%" |
| only makers | "Buys from $10 · market maker · US hours · 0.7%" |
| saving up | "Saving up: $3.40 of $10" |
| price only | "Only CoW Protocol quotes it; price only, no buying there yet" (built) |
| refused | "CoW Protocol refuses this wallet. Tried next: KyberSwap" |
| nothing | "No market here", with the issuer or chain that has one |

In the asset finder, what can be bought with the owner's own batch size comes first; the rest is folded under "listed, no route now", with a count. Listing 1,500 tokens as if they were alike is the panel's part of the problem.

### Who we depend on

No venue is needed for the engine to run. Each one gone costs coverage, never money.

| Gone | Lost | Left |
|---|---|---|
| Jupiter (both APIs) | Solana buying | Ethereum, BNB Chain |
| its order venue alone, or JupiterZ's makers | Ondo and thin xStocks on Solana | pools, about 3% of xStocks |
| KyberSwap | Ondo's and bStocks' depth on EVM | pinned pools |
| CoW Protocol | a price on screen (phase 1); a route (phase 4) | everything else |
| xStocks' API | the share price of xStocks and Ondo, and with it every maker-only buy | pools; Pyth with a key |

The last line is the real single point of failure: ADR 0032 makes the share price a condition, and one keyless source gives it. A second keyless source is an open question (section 11).

## 9. Phase 1: CoW's price (built)

`chains/evm/cow-api.ts` asks `POST /{mainnet,bnb}/api/v1/quote`, keyless, for a **verified** price, naming nobody; `cow-venue.ts` turns it into a `ReadOnlyQuote`; it stands in `alternatives`
beside KyberSwap's. What keeps it a price (tests: `price-only.test.ts`, `evm/cow-*.test.ts`):

- `executable` is false whatever the settings; `quote()`, the path of a buy, never asks it.
- It changes no status, no availability, no ranking, and its outage leaves nothing open.
- A price more than the impact limit under our own, or more than 10% over it, or with no price of ours to hold it to, has no amount, only the reason. The first two hold for
  KyberSwap and the Uniswap API as well while they are off.
- `verified: false` is shown as such in MCP; the panel says "price only".

What leaves the machine is new: CoW sees the server's address and which token is looked at. No wallet and no key; the tokens of a basket are asked about too,
at about the size of their buys, so which tokens a server holds can be guessed from it.

## 10. Alternatives

| | For | Against | Verdict |
|---|---|---|---|
| **Finish Jupiter's orders for xStocks** (phase 2) | the guard exists and accepted 16 of 16 live orders with a transaction; no gas; keyless; same chain as most money | minimum $10 and up; Solana only; one source | **first** |
| **CoW, signed orders** (phase 4) | we write what is signed; pays a recipient; no gas; real fills of poolless names on Ethereum from $12; reaches BNB Chain, where KyberSwap reaches none of these | a new kind of signature and state machine; an approval transaction first; unverified prices; no stock fill seen on BNB Chain | **second, on proof** |
| CoW on Solana | sponsors fee and rent, no volume fee for a year ([The Block](https://theblock.co/news/defi/2026-11-16-cow-swap-goes-live-solana-440840)) | alpha since 2026-11-16; its API and stock coverage: not found | watch |
| UniswapX | Ondo is traded there | a key; from about $300 an order (`PROVIDERS.md` [21]) | rejected: size |
| 1inch Fusion | xStocks names it as a door to xChange | a key per user; fills like CoW's, so no new source is expected | rejected while CoW is open; the key could be optional later |
| 0x | both issuers | a key, and stocks only after a request by email [18][19] | rejected: someone has to approve the user |
| The issuer's own API (xChange, Ondo's mint) | the source itself | onboarding | an extension point only: a key the user already has could make a venue of its own. Nothing may need it |
| More chains (Base, Robinhood Chain, Ink) | Base: 0.1% cheaper for money already there | they add an issuer, not the thin names ([the study](../research/2026-12-24-chains-for-stocks.md)); xStocks has almost no pools elsewhere | later, on its own merits |
| Exchanges | depth | fees for small buys; excluded by the owner | out |
| A relay, a pooled order, own market making | small sizes | a backend and other people's money | out |
| **Do less**: show only what fills | honest today, cheap | leaves out most names | **part of phase 2**: the finder puts what fills first |

## 11. Orders signed off chain: what can go wrong

For phase 4 only; ADR 0033 has the rules. An order is a message. Whoever holds it can have it filled until it expires, on its terms, and we can't take it back for free.

| Threat | Control |
|---|---|
| A field we didn't mean (receiver, token, amount, fee, hooks in `appData`) | the engine writes every field itself; `receiver` is the wallet or the address-book recipient; `appData` is one pinned constant; `feeAmount` 0; not partially fillable; balances plain ERC-20 |
| Signed for another contract or chain | the domain (name, version, chain id, settlement contract) is pinned and compared before signing |
| A bad price signed | the minimum comes from our own price and the strategy's limits, never from CoW's quote. No price, no order |
| Filled later than meant | expiry in minutes; none signed near a session's end |
| Emergency stop after signing | it stops new orders; one already posted can be filled until it expires, and the panel says until when. Cancelling on chain costs gas and is offered, not automatic |
| The same money spent twice | an open order claims its input like a sent transaction (`engine/wallet-work.ts`); a new one only after proof that the old can't fill |
| "Did it fill?" after a restart or a lost answer | the order's id is computed here and stored with the signature before it is posted. Filled: the settlement contract's event names the id. Never filled: the chain's time is past the expiry at confirmation depth and the contract's filled amount for the id is 0. Until one of them, unknown: the money stays claimed |
| The approval outlives the order | exact, never unlimited, as today; the allowance is to CoW's vault relayer, pinned, and shown among the wallet's approvals |
| The service lies or withholds | it can only fail to fill: the contract enforces the minimum |
| Signing becomes a habit | one signer for one typed structure, no general "sign a message"; the code-rules test counts every place that signs |

It costs an approval transaction, so "no coin needed" holds only after the first buy of a wallet.

## 12. Phases

Each ends with a test that can fail. Nothing starts before the one before it passed, and phases 2 and 4 need the owner.

| | What | Done when |
|---|---|---|
| **1. Prices** (built) | CoW read-only, prices held to our own | tests; and a run of `scripts/liquidity/measure.mjs` **in the US session**, not done yet |
| **2. Makers on Solana** (ADR 0031, 0032) | close the gap of 2.4 first; a wallet-bound check in the measurement; learned minimums; open the account; thin names save up; what fills comes first in the finder | in paper mode, 30 seeded thin names over five sessions: 90% of the buys planned at or above the learned minimum pass guard and simulation; none without a current share price; idle money never above one minimum per strategy |
| **3. Fills** | each buy keeps quote, fill, venue, source; a measurement shows both; sources labelled | after 100 live fills: the median gap between quote and fill is known per source, and shown |
| **4. CoW orders** (ADR 0033) | paper, then live behind an owner switch, Ethereum first or BNB Chain first by evidence | to start: on the chosen chain, 20 settled buys of poolless stock names read from chain, or one $5 order the owner places by hand on CoW's own page and that fills. To end: every threat in section 11 has a test; 20 live buys reconcile with no money unknown for over ten minutes |
| **5. Wider** | CoW on Solana, a chain, an optional key | its own ADR, with a measurement that shows names or cost nobody else gives |

**If only one thing is done, it is phase 2.** It needs no new signature, no new host and no new chain.

## 13. Open questions for the owner

1. **Should maker-only stocks wait for a share price** even under `ANY_TIME_DEX`? Recommended: yes. It means no thin names at weekends.
2. **May thin names save up together**, so that money kept for one buys another that is owed more? Recommended: yes, as a choice per strategy.
3. **Which wallet asks for the check?** An order that proves something names the strategy's wallet to Jupiter before any buy. It already does at each buy. Recommended: only for tokens in an enabled strategy, never when browsing.
4. **Is a signed order acceptable at all**, given that the emergency stop can't recall it for its last minutes? Recommended: yes, with an expiry of five minutes at most, and only after phase 3.
5. **BNB Chain or Ethereum first for CoW?** Prices say BNB Chain (42 of 50 against 24, from $1), fills say Ethereum. One $5 order by hand on BNB Chain would settle it.
6. **A second source of share prices**: Pyth needs a key. Is a free key acceptable as "recommended", or should maker-only buys rest on xStocks alone?
