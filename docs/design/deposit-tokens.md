# Which deposits fund a strategy

The Deposits step uses three choices. The panel and the server follow the same rule.
[ADR 0031](../adr/0031-deposits-on-chains-the-basket-does-not-buy-on.md) and the existing money rules still apply.

## What the owner sees

| Choice | Effect on a single network | Existing `triggerAssets` |
| --- | --- | --- |
| Pay with USDC and USDT | Both start selected where available. Either can be switched off independently. | The selected contract addresses from `CHAIN_STABLES` on the strategy network. |
| Add token | Search the current network and edit the list. Apply commits it to the draft. Cancel leaves it intact. | One explicit list, including any stablecoins still selected. |
| Any token | The wildcard replaces the list. Turning it off in the same draft restores the selection. | `["*"]`. The native coin requires its own opt-in, even here. |

The native coin normally pays fees. A single-network strategy never spends a deposit of an asset it is accumulating.
The explicit list is local to the draft while Any token is on. A saved wildcard carries no history of that list.
When the owner changes the main network, the form uses that network's defaults. Networks without pinned stablecoins keep their existing wildcard default.

## Example with several networks

For Ethereum with additional BNB Chain and Solana addresses, the owner chooses USDC, USDT or both once.
Choosing only USDC means the corresponding USDC contract or mint on each network. A token with the same ticker at another address does not qualify.
Extra addresses, a basket spanning networks, any such basket in a rotation, and existing lanes all matter.
Turning transfers off does not expand the list of deposits that fund buys.

The panel shows the effective stablecoins and hides Add token and Any token on lanes.
A saved wildcard means both stablecoins here. Editing either switch replaces the wildcard with an explicit list.
An incompatible explicit token stays visible for removal. Adding a network never silently sells, converts or drops that token.

## What the server does (2026-12-29)

- **Saving asks what crediting asks.** `assertPaidInWhatMoves` in [strategy-rules.ts](../../apps/server/src/api/strategy-rules.ts) refuses any
  token but USDT and USDC (`bad_trigger`) for a strategy with more than one network: from any basket of its allocation, from its deposit
  networks or from wallets it already has. [planner.ts](../../apps/server/src/engine/planner.ts) credits nothing else there.
- **Strategies saved before the check stay editable** while their list stays as it was and no deposit network is added.
- **The wildcard is stored as it is.** The panel and MCP (`pays with USDC, USDT on each of its chains`) say what it means on several networks.
- Not refused: a basket edit that adds a network to a strategy with another token on its list. Deposits of that token stay on the wallet, unspent.
- Tests: `apps/server/test/lanes/deposit-chains.test.ts`, `apps/mcp/test/format-paying.test.ts`.

If the owner wants a custom token to fund buys on the main network while other addresses accept stablecoins, first define
how a local deposit would be allocated and accounted for. That is a separate policy decision. This UI change authorizes no
conversion, new bridge asset or change to first-transfer approval. Only USDC and USDT may move between the strategy's own wallets.
