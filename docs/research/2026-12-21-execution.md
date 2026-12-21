# Why buys fail at the swap, and what the limits should be (2026-12-21)

Read-only: public quotes and simulations with a public address, nothing signed. Production numbers are counts over the last 14 days.
The decisions are in ADR 0008.

## Production, 14 days

Every strategy had slippage 1%, impact 3%, fee 1%, stock premium 2%. Confirmed / failed: Solana 179 / 5, Ethereum 18 / 1, BSC 12 / 0.

| What stopped or delayed a Solana buy | Times |
|---|---|
| no SOL for the network fee (37 of them one token) | 40 |
| US market closed | 22 |
| stock premium over the limit (12 of them IBMx, 3.85 to 4.05%) | 13 |
| fee limit | 12 |
| not tradable / no route | 5 / 5 |
| quote below our reference price | 4 |
| Jupiter 6001, the price passed the quote's minimum | 3 |
| 6020 | 2 |

The five failed Solana buys ($0.20 to $0.26, all stocks) ended after one attempt, 6 to 19 s after their quote. Four were bought by the next
batch 28 to 32 minutes later, the fifth (a Saturday) after 10.5 hours, all at the same 1%. Meteora DLMM Pro was in the route of four of the
five and in 9 of 179 confirmed buys: an association, not a proof.

- **6020 is a venue's error, not Jupiter's.** In the last 8,000 Jupiter transactions all five that failed with 6020 were raised by
  `dPro1D5wiqnGMH8vMDG23jh35btTHoWdyqXjqkqxe8n` (Meteora DLMM Pro), whose log names it `NotConsumingFullAmountIn`. Jupiter's own 6020
  is `InvalidProgramAuthority` (its on-chain IDL). The two production ones did not store their program, so theirs is inferred.
- **-32002 on sending again** is the RPC node's preflight refusing the transaction ("Blockhash not found" on a lagging node, or a simulation
  that fails for a moment). The node then forwards nothing, so a second send skips preflight.

## Does the price move past 1% while a swap is prepared?

A swap built from one quote, simulated 2, 3, 8, 15 and 25 s later; 23 xStocks, $0.20 and $10, 76 routes, 380 simulations, US market closed.
Paid against quoted: **-34 to +21 bps**, most of them 0. Size made no difference: $0.20 loses nothing to rounding.
Drift alone does not explain a refusal at 1%. A venue changing its own quote does; which one was not reproduced.

## Price impact of the same quotes, bps

| Up to 60 | 80 to 270 | 700 and more |
|---|---|---|
| AAPL AVGO COIN GLD INTC MU NVDA PLTR QQQ SPY TSLA UNH | AMD ASML CRWD IBM LLY NFLX ORCL, CRM at $0.20 | CRM at $10 (706), TSM (828), ADBE (1922), CSCO (5559 to 9829) |

Nothing lies between 2.6% and 7%.

## Time from quote to send

The driver itself on a public RPC and keyless Jupiter (one request per 2.1 s), one buy at a time: quote to simulated 2.2 to 2.3 s, plus 4.3 s
once when the fee estimate is not cached. A route that can't pay the recipient directly is refused locally in 0.1 s and costs no extra
time. So the 11 to 19 s seen in production are not explained by the fallback; the likely reason is other quotes waiting in the same paced
queue (5 to 9 requests). `quoteAgeMs` on each send now records it.

## Ethereum: gas inside the comparison

At 0.133 gwei each extra hop costs about 79k gas, $0.015. USDT to WBTC for $10: two hops paid 2 bps more than one and cost 15 bps more gas,
so the larger output was the worse buy.

## How far our own price is from a fair on-chain fill

$100 of USDC (Ethereum) or USDT (BSC) into 19 liquid tokens, best on-chain route, output valued at DexScreener's price, with the pools' fees
and the impact taken out; 4 rounds over 15 minutes, 76 quotes. Positive: the fill is worth less than our price says.

| Price | Lowest | Median | 95th percentile | Highest |
|---|---|---|---|---|
| read with the quote | -43 bps | -3 | 80 | 89 (SHIB) |
| read at the start, up to 15 minutes old | -53 bps | -1 | 85 | 106 (MKR) |

So 100 bps are allowed. One calm quarter of an hour: a volatile one would need more, and a buy refused then is checked again later.

Not measured: drift in regular US hours, crypto drift, and how far the price really fell in a 6001 (the error doesn't say).
