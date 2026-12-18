# Relay /quote/v3 fixtures: derived, not recorded

These eight files are what `POST /quote/v3` would answer for the eight quotes recorded from `/quote/v2` in `../relay/`, by the mapping
in Relay's migration guide (docs.relay.link/references/api/api_guides/migrating-to-quote-v3). **Nobody recorded them:** `/quote/v3`
needs an API key and none was available on 2026-12-18. `derived: true` and `derivedFrom` say so in every file.

What the derivation does (`../../relay/derive-v3.ts`, which the test `quote-v3.test.ts` runs again to keep these files honest):

- each item of a v2 step becomes a flat v3 step (`status`, `data`, `check` on the step; no `items`, no step `requestId`);
- `fees` is the breakdown v2 kept in `details.expandedPriceImpact` (`relay` renamed `platform`), plus `currency`; v2's `fees.gas` is the
  top-level `originGas`; `expandedPriceImpact` is gone from `details`;
- `deprecation` (a v2 notice) and the empty `depositAddress` v2 printed on Solana steps are dropped;
- `protocol.v2` is kept as recorded (it already had `hubType`); `request` is the recorded request plus `includeProtocolData: true`,
  which the client adds on v3.

The structure is the guide's; the **amounts of the fee components are only the USD figures converted into the input coin**, not
Relay's numbers. The tests use these files to show that the v3 parser turns each of them into the very quote its v2 original parses
to, so the checks, the order hash and the bridge adapter see no difference. When a key exists, record real v3 answers, put them here
(without `derived`) and let the same tests run on them.
