# Strategy configurator: decision (stage 04c)

Chosen: **(c) one page with a strong primary/secondary split, plus the read-back of (a) as a summary rail.**
The four decisions that move money (where deposits come from and how much, what to buy, when, where purchases go)
sit in one surface as plain controls: segmented controls for 2–3 short options, selects for lists, the address
picker for the destination. Everything else (fees, delivery way, schedule details, batch, price protection, venue,
limits) is one list of rows below, each showing its current value in one line and opening in place.
When a basket the strategy may buy holds a stock, a fifth decision joins the surface: "When to buy stocks" (after
"When to buy"). It is the one setting that decides how fast a deposit becomes stocks, so it is not a row: the pricing
policies are a radio group of cards, each with when it buys and, for the selected one, what protects the price and the
trade-off, and a live line (from GET /api/market and the shared `nextPolicyBuy`) with the time of the next possible buy.
The premium limit and the optional "Most over last close" guard (buying at once only) sit under the cards with an example.
A summary rail (beside the form from 64rem, under it on phones) reads the strategy back row by row, marks edited and
invalid groups, and jumps to them, replacing both the old section list and the prose summary.
A new strategy defaults to "Send to address" with the picker empty: Save is refused with the message on that field
until an address is picked or "Keep in wallet" is chosen. Saved strategies keep their mode.

Rejected:
- (a) sentence configurator with inline clause editors: reads well, but every change is a popover round trip, errors
  hide inside clauses, long Ukrainian clauses wrap badly at 360 px and the sentence grammar is costly to maintain.
- (b) stepped creation + separate edit view: two layouts to keep in sync, slower for the common edit (one field),
  and a step flow hides the totals until the end; the draft autosave and error focus would need step awareness.
- The 04a tiles: equal-weight cards for every option flattened the hierarchy and tripled the height on phones.

Update 2026-12 (issue #62): a new strategy now walks numbered steps with a Review step before Create; a saved strategy keeps
the section rail. See `docs/design/strategy-wizard.md`.
