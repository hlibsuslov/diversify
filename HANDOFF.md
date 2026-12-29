# HANDOFF

## 2026-12-29 15:55 — Three follow-ups of send many: #175, #176, #177 (Claude, fix/book-removal)

- #175, `fix/live-only-fills`: what was confirmed live is never filled on paper. With live off, a one-time run's unsigned buys fail and their money is back in the pot. The
  purchase after a bridge fails and the bridge asks the owner (`REQUOTE_REQUIRED`), who buys again (`POST /api/crosschain/bridges/:id/requote`) or keeps the USDC.
- #176, `fix/evm-gas-before-sign`: a withdrawal on EVM is signed only while the coin covers its fee beside what is in flight (`nonceTurn`), else it fails by name and can be
  retried. A close with a conversion sets a fee apart for what it sends on, or closes nothing (`fee_not_free`).
- #177, `fix/book-removal`: removing an address from the book cancels the withdrawals to it that aren't signed yet (`removeFromBook`) and answers how many (`cancelled`). One
  to an own wallet, or confirmed by password for that send alone, stays. A conversion or purchase that pays the address is refused before signing, as before.
- Open, seen in a simulation: a purchase, its approval and a forward on EVM are still signed without that look at the coin. The answer there is another one: a purchase gives
  its money back to the pot, a forward has to wait for coin.
- Open, by reading the code: the last buys of a strategy that is closed with "invest" don't remember that they were confirmed live, so with live off they are filled on paper.
- Open for the panel: a button that buys again after a bridge, and the number of cancelled withdrawals after an address is removed.

## 2026-12-29 15:06 — A send of many assets in the mock panel (Claude, feat/send-many-ui)

- #170 to #173 are in `main`. `pi` still runs v0.4.0: they arrive with the next release, which restarts the server and locks the vault.
- The mock answers the three group routes and the `send_group` event: `?mock=live,send-many`, with `,send-fails` for an asset that isn't sent and `,send-serial` for one after another.
- Next for the panel: `withdraw-dialog.tsx` still posts one withdrawal per asset; move it to the group request (`docs/design/send-many.md`, "What the panel shows"). The window also keeps its scroll between steps, so a long review opens the result below its headline.
- Next for the engine: what was confirmed live is never filled on paper after a bridge or in a one-time run; EVM gas looked at before signing; removing an address stops its waiting withdrawals. Then the smallest live test: two cheap tokens and about 0.01 SOL to an own address, the same with BNB.

## 2026-12-29 14:45 — Send many: live switched off in the middle (Claude, feat/send-many-backend)

- Fixed, failing tests first: with live trading switched off, what was confirmed live and not signed yet was filled on paper and shown as confirmed. Every withdrawal,
  purchase by hand, conversion and close of token accounts now fails instead, gives strategies' coin back and can be retried (`onlyForReal` in the executor).
- Fixed: a recipient's token account closed after a send was queued was opened again with strategies' coin. Free coin pays it now, or the asset fails by name.
- The owner accepted ADR 0035 on 2026-12-29. #172 is merged in.
- Open, the same false "done" elsewhere, by reading the code: the purchase after a bridge takes the mode of the moment it starts (`startBuy` in `bridge.ts`), and
  the buys of a one-time run confirmed live are filled on paper once live is off.
- Next, each as its own pull request after #173: gas of a single EVM withdrawal is not checked before it is signed; removing an address from the book doesn't stop
  what is queued to it. Then the smallest live test, as below.
- CI: `parallel-speed` ("shared forwards", limit 40 s) took 44.8 s once. 56 runs here with this change and 56 without it gave 28 to 36 s, the same spread, so its
  limit was left alone. Re-running only the failed shard doesn't help: the coverage job merges the report of the first attempt. It takes a new run.

## 2026-12-29 13:38 — Send many: what the review found (Claude, feat/send-many-backend)

- Fixed, each with a failing test first: gas that rose between queueing and signing (nothing is signed on an EVM chain that the coin can't pay for beside what waits;
  "max" waits for the tokens and is measured again); rent of a shared Solana transaction goes to the asset that opened the account; with live off, what is sent is
  still followed, lowest nonce first; only the owner's own request shares the wallet (`params.ownersSend`), not a key's, a closing strategy's or an approved request's.
- An address confirmed with the master password and not saved was accepted by `/api/withdraw`, and then the transfer failed. It is remembered for that send now
  (`params.confirmedTo`). ADR 0035 says what stops a send: the emergency stop does not, as for every withdrawal of the owner's.
- Open, also on `main`: a single withdrawal of a token is signed even when the coin can't pay for its gas; the node then refuses it until coin arrives.
- Nothing was sent for real.

## 2026-12-29 12:36 — Many assets in one send, and who chose a strategy's wallet (Claude, feat/send-many-backend)

- `POST /api/withdraw/group` with an estimate, a status and the stream event `send_group`: one request, one password check, one write. Solana packs six tokens a
  transaction, four in flight; EVM takes consecutive nonces, 16 in flight; the coin goes last. [ADR 0035](docs/adr/0035-one-send-of-many-assets.md) is accepted:
  it lets the transfers of one send share the wallet, nothing else. Contract for the panel: [send-many.md](docs/design/send-many.md).
- 20 tokens and the coin, simulated confirmations: Solana 66 → 8 s, BNB Smart Chain 15 → 6 s, Ethereum 252 → 25 s. `DIVERSIFY_SIMULATOR_CONFIRM_MS=3000` shows it.
- The slow send of last night: 50 of its 192 s were the engine's; the rest was the panel's wait for reads (#170) while the server's own Solana endpoint refused them,
  most likely a temporary rate limit. The log now says so when it happens (`rpc.limited`).
- MCP: `create_strategy` names a wallet nobody chose and says that purchases stay on it; `update_strategy` and `set_strategy_enabled` too.
- Next: the panel's send window moves to the group (feat/send-many-ui). Open: no real send was made. The smallest live test is two cheap
  tokens and a little SOL to an own address, then the same on BNB Smart Chain.

## 2026-12-29 12:28 — The owner's panel refinements, ready to merge later (Claude, feat/panel-refinements)

- The three interface commits of `feat/deposit-networks-ui` that main lacked, on top of #171: a new page starts at the top, the appearance settings
  are one group on phones, a transfer's result is compact and keeps its actions in view (the three entries below). The design is unchanged.
- Not taken: `b1c1b860` (basket row details) and `f28db53f` (token picker) are in main already, through #160 and #164.
- Fixed: a row the keyboard reached could hide behind the result's actions; the Ukrainian "Open Activity" ran out of its button at 360 px.
- Next: the owner's word to merge. `send-result.tsx` and `withdraw-dialog.tsx` are shared with `feat/send-many-ui`.
- Seen, not changed: the send window keeps its scroll between steps, so a result can open below its headline after a long review.

## 2026-12-29 11:40 — Compact transfer results (Codex, feat/deposit-networks-ui)

- Inline explorer links, wrapping status and amount, shared sticky actions. No change to transfer logic. Verified at 360 and 1440 px including a synthetic 37-row list and long Ukrainian status. Passed 39 Playwright cases, web typecheck, Biome and 6 code rules. Ready for review on 5214.

## 2026-12-29 11:38 — Mobile appearance (Codex, feat/deposit-networks-ui)

- Aligned the three controls in one phone surface with a full-row palette link. Checked English and Ukrainian at 360 px and the unchanged desktop layout at 1440 px. Next: send results.

## 2026-12-29 11:37 — Tab navigation (Codex, feat/deposit-networks-ui)

- Reset scroll on path changes except history and hash navigation. Verified all six tabs from 520 px at 360 px. Added a mobile regression test. Next: appearance and send results.

## 2026-12-29 12:09 — Sending several assets: the panel no longer waits (Claude, fix/send-wait)

- v0.4.0 is out, signed, and runs on `pi` (installed by the new script, the vault was unlocked after it). `main` and `v*` tags are protected, squash only. Merged branches are gone.
- The owner's send of 9 assets on Solana took 192 s; the network needed 2 to 6 s for each. The panel awaited a refetch of balances and one estimate per asset after every post, on nodes that limit those reads. Now the posts follow each other and nothing is estimated while sending.
- Next: `feat/send-many-backend` (one request for the group, shared Solana transactions, consecutive nonces, ADR 0035), `feat/send-many-ui` (mock: `?mock=live,send-many`), `feat/panel-refinements` (the owner's three interface commits).
- Open: the same send on real nodes after a release; rollback script never run.

## 2026-12-29 02:50 — v0.4.0 prepared, the server installs releases (Claude, chore/release-0.4.0)

- `pi` runs main 155b0b9e. Its watcher no longer deploys a merge to `main`: it installs GitHub's Latest release, by digest, after checking the signature. The scripts are `/data/build/diversify-{watch,deploy,rollback}.sh`; the former two are beside them as `*.main-deploy`.
- Merged as squashes: #162 named releases, #163 readable changelog, #164 token window, #165 the accrue names are gone. From here one task is one pull request ([docs/RELEASING.md](docs/RELEASING.md)).
- Next: the signed tag `v0.4.0: A new panel` after the owner's yes. v0.4.0 has steps of its own in `UPGRADING.md`, so the server holds it once: `APPROVE=v0.4.0 /data/build/diversify-deploy.sh v0.4.0`. Then the names of the earlier releases.
- Open: a first live move between networks; a whole run of the new deploy script; a run of the rollback script.

## 2026-12-29 01:40 — Token window for baskets (Codex and Claude, feat/basket-token-window)

- Codex: the basket's token window is narrower and calmer, the kinds are a menu, each row shows the contract with a copy button, and a slow search never picks a row of the previous text. Taken from its uncommitted work in `deposit-networks-ui`.
- Claude: brought `Picker` back under the complexity limit with no change in behaviour. #160 is live on `pi` (3337d86e); this follows it.
- Next: the owner unlocks the vault after this deploy. A first live move between networks is still unchecked.

## 2026-12-29 01:23 — Compact basket row details (Codex, feat/deposit-networks-ui)

- Simplified the expanded basket row and its network comparison. Removed repeated fee messages, nested cards, dividers and status pill backgrounds. Kept the market warning, liquidity details and alternative controls.
- Verified TSLAx at 360 and 1440 px, light and dark, clean console. Passed 46 Playwright cases, 56 unit tests, web typecheck and code rules. Ready for review on port 5214.

## 2026-12-29 01:26 — Full-screen terminal (Claude, feat/cli-fullscreen)

- `diversify` takes the whole window and gives the shell back on leaving; wheel, PgUp and PgDn scroll ([design](docs/design/cli.md#interactive)). `diversify watch` stays inline.
- Fixed: `get-deposit-addresses` named one address per strategy and called its other networks' addresses "not invested". Shown as a list of whole addresses now.
- `create-strategy` and `update-strategy` take `laneWallets`. The rest of the panel's functions already have commands; passkeys need a browser.
- Checked in a real Windows terminal at 110×34 and 60×20 against a sample engine. Not checked: macOS, tmux, SSH.

## 2026-12-29 01:15 — Accepted tokens checked on the server (Claude, feat/deposit-networks-ui)

- Did the backend part of [deposit token choices](docs/design/deposit-tokens.md): a strategy on several networks can only be saved with USDT, USDC or "any token";
  another token used to be accepted and its deposits were never credited. Older strategies stay editable. The MCP text names the coins that count.
- All of tonight's branches (deposit networks, this panel work, logos, softer limits, data speed) go to main together, for one restart.

## 2026-12-29 01:08 — Deposit token choices (Codex, feat/deposit-networks-ui)

- **Next for the backend agent** — done, see the entry above; [the rule](docs/design/deposit-tokens.md). Align validation with actual crediting for all lane sources, expose eligible tokens per network and preserve existing strategies. Supporting custom local tokens alongside additional deposit addresses needs a separate policy decision.
- In the panel, USDC and USDT start selected on the supported main networks. Add token edits the explicit list. Any token is a separate opt-in with native coin and basket exclusions explained. The editor, Review and card summaries show the stablecoin limit on lanes. No server or contract changes.
- Verified English and Ukrainian at 360 and 1440 px with clean browser consoles, 36 mock Playwright cases, 1,840 web tests, typecheck, code rules and lint (existing warnings only). Preview at http://127.0.0.1:5214/strategies.

## 2026-12-29 00:59 — Strategy layouts (Codex, feat/deposit-networks-ui)

- Wallets and Strategies share a layout picker with independent stored preferences. Cards keep the existing solo and short-list previews. Compact grid fits up to three columns, and List expands each strategy's rules without opening the dialog.
- Checked both languages at 320–1440 px, light and dark, 42 distinct Playwright cases across runs, 29 related unit tests, lint, code rules and web typecheck. UI only. Preview on port 5214. Ready for review alongside the deposit changes.

## 2026-12-29 00:51 — Strategy deposit setup (Codex, feat/deposit-networks-ui)

- The Deposits step now offers full-width network choices, automatic or free-wallet assignment and compact stablecoin controls. A fixed-network mode of the shared picker edits the token set with contract addresses, copy and an explicit Apply action. Uses the existing rules of ADR 0031.
- Checked English and Ukrainian at 360 and 1440 px in both themes, 47 targeted mock cases across runs and all 25 mobile cases, 1,837 web tests, web typecheck, lint and code rules. Contract snapshots unchanged.
- Preview at http://127.0.0.1:5214/strategies. Ready for review on top of feat/funding-chains. No merge or live actions.

## 2026-12-29 00:05 — Deposit addresses on other networks (Claude, feat/funding-chains)

- A strategy may take USDT and USDC on chains its basket doesn't buy on (`depositChains`, ADR 0031): USDT sent to BNB Smart Chain is moved to Solana or
  Ethereum by the existing lane transfers. Panel: Strategy, Deposits, "Also take deposits on", with a free wallet of the owner's choice. Also in MCP and the setup file. No migration.
- `strategyChains` is now every chain with a wallet; `buyingChains` is where money may be moved to. `owePots` splits money on a deposit-only chain before each funder round.
- Security review done, its four findings fixed with tests: the owner's approval now also names which chains buy, so a basket that starts to buy on a deposit chain asks again.
- Known on Windows, on main too: two `gas-history` tests (EPERM on their temp folder) and six in `apps/mcp` (file modes, SIGTERM).
- Not merged: waits for the owner's word (the merge restarts the server and locks the vault). First live use: a little BNB on the new wallet, then approve the first move.
## 2026-12-29 00:20, Claude: logos for stocks whose issuer gives none (feat/stock-logos)

- Binance's bStocks list has no logos: 83 of the first 100 bStocks showed the drawn ticker. `IconService` now ends its search with the logo another
  issuer (Ondo, then xStocks) published for the same share. Own sources still go first; no new host is contacted.
- `sameShare` compares ISINs where both are known, else tickers from the issuers' lists: bStocks, Ondo and Backpack have no ISIN. A second session
  read the 164 pairs that gained a logo by name: none was the wrong company.
- Its measurement with real downloads, 2026-12-29: bStocks with a logo go from 25 to 116 of 121 (still drawn: BNCB, ARTYB, AGPUB, EWZSB, USDEB),
  Backpack from 1 to 74 of 78.
- A miss is remembered for a day and the browser keeps a drawn icon for up to an hour, so after a deploy the icons fill in within about 25 hours.
- Not merged: waits for the owner's word.
## 2026-12-29 00:33, Claude: softer limits for small buys (feat/softer-buy-limits)

- ADR 0034: `softLimitPct` (at most a cent and half of the limit over it) in placement and before an automatic buy; a share's price within 3% vouches for a thin
  pool; "auto" counts a fee of a cent or less as worth paying from $0.10 a buy; `next-split` plans as the scheduler does (`splitAhead`). No strategy's settings change.
- PR open, not merged: the merge restarts the server and locks the vault.
- Known, not done (the owner's fee report of 2026-12-28, not checked here): a forward on BNB Smart Chain read a stale nonce from its RPC and was sent again 41 s later;
  the rent of a recipient's account counts as a fee of three Solana forwards; buys are tried every 10 minutes while the wallet lacks SOL; 28 of 35 buys on BNB
  Smart Chain needed a forward of their own. `next-split` still splits a basket on several chains by weight alone.
## 2026-12-29 01:10 — Data path, steps 1 to 5, the day of a buy, the opening picture (implementation, feat/data-speed)

- Built from `docs/design/data-speed.md`, a commit per step; its Result section has the numbers. Home's total equals the portfolio's live purchases on the seeded year and at ten times.
- Migration 35: `executions.confirmed_at`, and `executions_bought` goes by it. A new reader of buys by day uses `BOUGHT_AT` (`db/store.ts`), never `created_at`.
- Both owner questions are answered and in the plan. Open: steps 6 and 7. After a week on the Pi, read `api.slow` in the log to decide on step 6.
- Not merged: a merge restarts the live server and locks the vault, so the owner decides.

## 2026-12-29 00:33 — Data path audit and plan (feat/data-speed)

- `docs/design/data-speed.md`: measured baseline, findings, 5 independent steps for now and 3 for later. Scripts: `scripts/data-speed`. No product code changed; not pushed.
- Next: step 1 (analytics stops waiting for prices), then step 2 (Home stops adding test buys and sales to its total). Two questions for the owner at the end of the document.

## 2026-12-28 21:07 — Portfolio hover tracking (Codex, feat/strategy-align)

- Disabled Recharts' 400 ms tooltip movement on portfolio and asset price charts. Verified direction changes at 2043, 1440 and 360 px, 7 mock portfolio tests, Biome and web typecheck. Ready for integration.

## 2026-12-28 20:58 — Send asset picker (Codex, feat/strategy-align)

- Single-send radio tiles show sendable units and USD, with search above six holdings and a narrow row layout on phones. Updated multiple selection styling. No transaction logic changes.
- Verified desktop and 360 px, dark and light, web typecheck, Biome, code rules and 13 mock withdrawal tests including keyboard selection. Ready for integration.

## 2026-12-28 20:53 — Wallet layouts and address selection (Codex, feat/strategy-align)

- Network-scoped deposit picker with search and manual cycling, saved destination selector, gas runway and persistent cards, dense grid and list. Preview on 5214/wallets. No transfer logic changes.
- Checked desktop and 360 px, both themes, web typecheck, Biome, code rules and 27 mock wallet/withdraw tests. Ready for integration after the single strategy commit.

## 2026-12-28 20:40 — Single strategy preview (Codex, feat/strategy-align)

- One strategy now shows the pot, deposit address, estimated split with readiness, recent buys and rules. Multi-card layout unchanged. Preview at /strategies?mock=strategies-1 on 5214.
- Verified 360, 1440 and 1798 px, 24 Playwright tests, code rules, Biome and web typecheck. Include this follow-up when integrating the grid branch.

## 2026-12-28 17:30, Claude: Try now for a failed buy, everything for one PR (feat/retry-now)

- One branch for the next PR: feat/key-fields + codex/key-dialog + feat/strategy-align + this. feat/ui-polish was already in main.
- `state.retryAt` says when a token set aside after a failed buy is looked at again; the owner's run-now ends such holds first (`RETRY_BY_HAND`, `releaseFailed`). Preview: `?mock=retry`.
- Not merged: waits for the owner's word (the merge restarts the server and locks the vault).

## 2026-12-28 15:45, Codex: dark field contrast and neutral Test buttons (codex/key-dialog)

- Dark editable controls share a fill across cards and dialogs. Removed the bright idle outline in Connections, kept its focus cue local and gave both Test actions a compact gray button with an activity icon. No changes to saving or money movement.
- Reviewed the key and RPC editors, Telegram, limits, deposits, wallets and asset picker in Chromium. The local mock preview is on port 5213. Ready for owner review.

## 2026-12-28 15:40, Codex: RPC editor (codex/key-dialog)

- Shared the service key dialog layout, field contrast, help and test action with RPC. Each result sits by its masked address. Test all validates and includes the draft URLs without saving. Closing drops late replies.
- Checked the mock at 360 and 1440 px, 26 Playwright tests, web typecheck, Biome and six code rules. Next, check field contrast across the panel.

## 2026-12-28 15:34, Codex: dark service key field contrast (codex/key-dialog)

- Increased the dark fill and outline contrast for the framed service key field only. Kept the existing focus and error colors.
- Checked desktop and 360 px in Playwright, including graphite and light themes. Biome and all 11 Connections tests passed. Ready for review on the mock preview at port 5213.

## 2026-12-28 15:29, Codex: compact service key dialogs (codex/key-dialog)

- Based on the preview at 9e9417d6. Moved the provider link and collapsible guide next to the field, removed dividers, softened the dark field and kept Test as an icon and text link with a check and latency. Paste failures return focus to the field. Late test replies are discarded on edit or close.
- Extracted the existing RPC fallback view to keep both editors within the complexity limit. No provider API or storage changes.
- Next: review the mock preview at port 5213. No merge or live restart.

## 2026-12-28 16:10, Claude: key and endpoint fields (feat/key-fields)

- `secret-input.tsx` is the one field for keys and tokens (Telegram, service keys): Paste, eye, Clear. RPC endpoints: an eye per endpoint with a hidden part, Paste in the add field. A saved key still never comes back from the server.
- Owner asked to ship it to main: the merge restarts the server and locks the vault.
## 2026-12-28 15:45 — Strategy grid alignment (Codex, feat/strategy-align)

- Compact cards share row heights within each pair. Mobile wallet labels get a full line. Progress stays aligned when a target exists. Preview on 5214.
- Verified 360–1798 px, English and Ukrainian, both themes, 18 strategy Playwright tests including row alignment, code rules, typecheck and Biome. Ready for integration.

## 2026-12-28 15:45, Claude: Telegram card approved, merging PR #151

- Owner approved the card: "Bot" and "Account" groups, no token change in place (disconnect, then connect), `@ | ID` inside the field, the mascot shuts its eyes over the token. Disconnecting still drops the report choices.
- The merge restarts the server: the vault needs unlocking. The preview runs from `.claude/worktrees/preview` on port 5213.

## 2026-12-28 13:40, Claude: bot picture, avatars and profile (PR #151, not merged)

- Later the same day: avatars also on white (`<id>-light.jpg`), a new picker dialog, `GET/PUT /api/integrations/telegram/profile` (name, about, description), `DELETE .../avatar`, the Telegram card rebuilt around the bot's profile.

- Done: the portfolio picture uses the black palette and has no PAPER/LIVE badge; six avatars (`scripts/mascot/telegram/avatars.py`, owner approved all), chosen in a dialog on Settings › Notifications and sent with `setMyProfilePhoto`; a new bot gets `calm`.
- Next: merge when the owner says so (restarts the server and locks the vault). The bot already connected keeps its old photo until one is picked.
- Not checked: a real upload to Telegram (tests use a fake).

## 2026-12-28 11:50 — README pictures retaken (Claude Code, docs/readme-shots)

- PR #148 (palettes, strategies two per row, settings) is merged. All 46 framed pictures retaken from it with `capture-screens.mjs`, which passed every icon check; light ones looked through.
- Not merged yet: any merge to main restarts the live server and locks the vault, so it waits for the owner's word.

## 2026-12-28 11:05 — Light palettes and dark jade and iris (Claude Code, feat/ui-polish)

- Owner's feedback: black cobalt and graphite are liked and stay as they were (computed tokens unchanged). The light default is the previous white theme with the new status and destination colors; light graphite, jade and iris are the same surfaces in another hue. Dark jade and iris are the black theme with other accents.
- Jade and iris accents follow the 21st.dev themes Emerald Slate and Violet Halo. The owner expects 21st to be used for theme work.
- Committed Codex's unfinished two-column strategy grid as it was, and widened the viewport of one integrations e2e test: the limits column now depends on the table's width.
- Next: the owner reviews on the local panel (`vite --mode mock --port 5212` in this worktree) and comments. Not pushed, not merged.

## 2026-12-28 10:19 — Sign-in wallet rows (Codex, feat/ui-polish)

- Moved Add to the section header, paired addresses with Copy and highlighted the current session. Checked 360 and 1440 px, web typecheck and three account and wallet tests. Ready for integration.

## 2026-12-28 10:15 — Home notices and settings details (Codex, feat/ui-polish)

- Removed the Home notice panel, grouped palette swatches in a standard section, simplified account actions and replaced network subhead bands with inline headings.
- Checked Chromium at 360 and 1440 px, 14 targeted Playwright tests, typecheck and Biome. Ready for integration.

## 2026-12-28 10:07 — Unified Settings surfaces (Codex, feat/ui-polish)

- Headings and section actions now sit above one surface for related rows. Added inset dividers and consistent Overview grouping. API key columns adapt to container width.
- Checked all 11 settings pages at 360 and 1440 px, plus intermediate widths for keys. 12 Playwright checks, six code rules, web typecheck and Biome passed. Ready for integration.

## 2026-12-28 10:03 — Account color palettes (Codex, feat/ui-polish)

- Four presets per mode, four overlapping swatches each, with a shortcut from Overview. Browser-local preferences apply at startup and follow system changes independently. Cobalt remains the default.
- Web typecheck, Biome, 11 account/preferences browser tests, settings map and code rules passed. Checked final swatches and persistence at 360 and 1440 px. Ready for integration.

## 2026-12-28 09:56 — White and cobalt light palette (Codex, feat/ui-polish)

- Updated 57 light colors, improved chart bar and button hover contrast. Dark palette preserved.
- Checked Home, Strategies, Portfolio and Trading at 360 and 1440 px in Chromium, with no overflow or console errors. Biome and web typecheck passed. Ready for design review.

## 2026-12-28 09:54 — Black and cobalt dark palette (Codex, feat/ui-polish)

- Replaced all 57 dark colors with neutral black surfaces, cobalt accents, red errors and orange on graphite. Adjusted dark button states and chart bars. Light theme unchanged.
- Checked four mock pages in Chromium at 360 and 1440 px, no overflow or console errors. Biome and web typecheck passed. Ready for design review.

## 2026-12-28 09:46 — Settings command palette (Codex, feat/ui-polish)

- Adapted Origin UI command styling to the shared cmdk module. Added current-page shortcuts before typing, keyboard toggle and compact responsive navigation. Kept guarded navigation and existing Dialog.
- Web typecheck, Biome, 6 code rules and 9 settings shell browser tests passed. Checked English and Ukrainian in Chromium at 360 and 1440 px. Ready for branch integration.

## 2026-12-28 09:32 — Trading controls and compact API access icons (Codex, feat/ui-polish)

- Split emergency stop and trading mode above limits, without a panel or dividers. Retained both confirmations. Reduced access icons and kept hover details.
- Web typecheck and Biome passed. Checked mock paper/live layouts and dialogs in Chromium at 1440 and 360 px, and desktop access tooltip. No console errors. Ready for integration.

## 2026-12-28 09:29 — Orange settings indicators (Codex, feat/ui-polish)

- Used orange-500 for sidebar warning dots only. Checked Chromium at 1440 and 360 px on port 5212. No console errors. Ready for integration with the UI branch.

## 2026-12-28 09:29 — Basket details and settings polish (Codex, feat/ui-polish)

- Separated network costs and issuer comparison from same-chain fallback assets. Moved appearance to Overview with a redirect. Slimmed down trading mode, kept live transfer warnings, clarified client selection and key permissions, and stabilized key dialogs. No changes to execution or permissions.
- Checked desktop and 360px in Chromium, light and dark, including mock live mode. Web unit tests (1806), targeted Playwright mock/mobile (131, then 53 reruns and a key size regression check), code rules, web typecheck and lint passed. Local mock preview on 5212.
- Next: integrate the branch after review. No open questions.

## 2026-12-27 23:59 — `feat/telegram-mascot`: маскот в Telegram (Claude Code)

- `scripts/mascot/telegram`: 32 настроения одной командой (`make.py`) в четыре пака: стикеры 512 px и эмодзи 100 px, неподвижные и движущиеся. Нужен `--ffmpeg`,
  полная сборка около 5 минут и до 20 ГБ памяти на 10 процессов; `--draft` рисует лист для просмотра за полминуты.
- Эмодзи опубликованы от бота владельца `hlixli_mosaic_bot`, ссылки и id в `published.json`. Удалять наборы владелец запретил, новая картинка = новый набор.
- Бот: осьминог на карточке портфеля (`card.py` → `notify/mascot.json`), кастомные эмодзи в тестовом сообщении и «Vault locked». Без Premium у владельца бота
  Telegram сам оставит обычный эмодзи. Живой отправкой не проверено: инструкция владельца запрещает `send*` от того бота.
- Дальше: обычные стикеры (`stickers/`) готовы, но не залиты, ждут слова владельца.

## 2026-12-27 23:04 — Strategy overview and deposit controls (Codex, feat/strategy-overview)

- Based on feat/mascot at 588eace9. The saved strategy window groups balance and schedule, estimated split and delivery, token readiness, transfers and recent buys. The split marks deferred assets using the readiness response. Basket history includes catch-up details. The simplified StrategySummary no longer needs its complexity exception.
- Deposits uses labeled switches for stablecoins, with the native coin still a separate opt-in. Defaults, draft ordering, persistence, money rules and server behavior are unchanged.
- Verified on Chromium at 360, 1440 and 1708 px, EN and UK, light and dark. Lint, recursive typecheck, 1806 web tests, six code rules, 79 focused mock/mobile scenarios and three owner scenarios on an isolated paper simulator passed.
- Rebased onto main after #145, with the changelog and the two README pictures of this window. Goes to main as its own PR.

## 2026-12-27 21:16 — Dashboard and wallet details (Codex, feat/dashboard-details)

- Based on feat/mascot at 066e247d, the version served on port 5199. All 13 Home widgets now share tighter spacing and headings. The strategy row opens the editor, while the basket opens a list of assets, networks and exact weights. Holdings expand in place. Customize Home has clickable library tiles, a mobile shortcut and refreshed previews.
- Removed the divider above the Portfolio chart. Wallet assignment separates creating a strategy from choosing an eligible one and explains how existing funds differ from new deposits. EN and UK updated. No money, API or persistence changes.
- Checked Chromium at 360 px and desktop widths in light and dark, including Ukrainian. Lint, recursive typecheck, all 1803 web unit tests and six code rules passed. Playwright mock and mobile reported 474/479 on the initial run during edits. All 55 focused cases passed on repeat including the five chain-lanes failures and new coverage. The Windows sandbox stalled during Playwright server teardown. The repository test run was interrupted by MCP failures. Eight unrelated MCP tests still fail on Windows (shell, paths, permissions and signals). The timed-out EVM scan passed on retry.
- Merged into feat/mascot at 22:00 the same day, which went to main with it.

## 2026-12-27 19:30 — `feat/mascot`: маскот вместо логотипа, новые уведомления, прятки с паролем (Claude Code)

Схема базы и правила денег не менялись; у каталога активов появились новые необязательные параметры. Описание персонажа, мест и правил: `docs/design/mascot.md`.

**Что сделано**
- По решению владельца пиксельная форма осталась только терминалу (`packages/shared/src/mascot`), в панели, PDF и на вкладке маскот всегда 3D.
  Внутри панели его рисует `components/common/mascot.tsx` по лентам кадров `src/assets/mascot` (делает `scripts/mascot/sheets.py`, полторы минуты).
- Маскот живёт: `lively-mascot.tsx` (безделье, курсор, нажатие), `mascot-stage.ts` (`play()`: реакция на действие; её показывает фигура страницы, а если её не видно, шапка).
  Запрос говорит, как на него ответить, через `meta.answers` (`mascot-answers.ts`, `use-answers.ts`).
- Место на странице постоянное: `page-mascot.tsx`, сценарии в `portfolio-scene.ts`, `section-scene.ts`, `activity-scene.ts`. Настройки: `settings-figure.tsx`.
- Мысли в шапке: `layout/thoughts.ts` (что и когда), `use-thoughts.ts`. Выключатель «живой / спокойный»: `lib/mascot-pace.ts`.
- Заново сделаны меню аккаунта (`account-menu.tsx`), Overview настроек (`overview-sheet.tsx`) и окна с названиями (`window-form.tsx`).
- Шапка: `features/live/engine-mood.ts` выбирает состояние, `engine-news.ts` помнит шаги и события. Уведомления: `notify.tsx`, `toast-model.ts`, `toast-mood.tsx`.
- Итог каждой пачки показан в своём уведомлении (`batch:<id>`), старт — в отдельном (`run:<стратегия>`): успех в одной сети не затирает ошибку в другой.
  Сервер ставит `UNVERIFIED` любому неудачному переводу, который был подписан; доказанный отказ отличает `fateUnknown` (`send-model.ts`) по тексту ошибки.
- Пароль: `features/auth/mascot-cover.tsx` ходит по кадрам `public/mascot/cover.webp`. Лист и таблицу кадров делает `scripts/mascot/cover.py`, руками их не править.
- 3D-анимации 22 эмоций: `scripts/mascot/films/<эмоция>.py`, сборка `cut.py` (около 3 минут), просмотр одной: `preview.py`.
- Исправлена ошибка выпуска 0.3.1: переход на другую страницу перезапускал живое соединение и терял уведомление о конце покупки.
- PDF о продукте: `apps/web/scripts/one-pager`. Картинка для GitHub: `apps/web/scripts/social-preview.mjs`, загружается в настройках репозитория вручную.

- Первый блок главной: `home-status.tsx`, `purchase-bars.tsx`, расчёты в `home-stats-model.ts` (все периоды режутся из одной истории `useAnalytics("all", true)`).
- «Deposit addresses» на главной: `deposit-addresses.tsx`, `address-entries.tsx`, `gas-line.tsx`; правила группировки, пороги газа и QR прежние.
- Окно «Find an asset»: `asset-finder-*.tsx`, состояние в `asset-finder-state.ts`. Поиск, фильтры и сортировка идут на сервере по всему списку (`packages/shared/src/asset-find.ts`,
  `engine/asset-catalog.ts`), старые запросы отвечают как раньше. Столбец назван «Est. cost», а не «fee»: это влияние на цену, комиссия площадки и сети вместе.
  Сервер хранит посчитанные строки покупки, а не страницы: 1500 активов с очередью замеров считаются 0,95 с, повтор 5 мс; на Raspberry Pi не измерялось.

**Осталось**
- Решает владелец: переходить ли на настоящую 3D-модель (проба в локальной ветке `feat/mascot-model`), смягчить ли глаза в `sign`, какие из шести новых эмоций взять,
  менять ли старый логотип на карточке портфеля в Telegram-боте.
- 360×700 на украинском: кнопка «Продолжить» при выборе пароля на 25 px ниже края. 768 px на украинском: вкладки заходят под кнопку с глазом (было и раньше).

## 2026-12-27 01:45 — `docs/pictures`: все снимки панели переснимаются одной командой (Claude Code)

**Что сделано**
- `node apps/web/scripts/capture-screens.mjs [имена]` сам поднимает мок-панель, снимает 24 окна в двух темах и оформляет их в `docs/media/framed`.
  Скрипт падает с названиями, если картинка не загрузилась, вместо логотипа буквы или не видно нужной сети.
- Данные для снимков: `?mock=showcase` (`src/dev/mock-showcase.ts`), обычный мок не изменился. Логотипы акций и фондов лежат в
  `apps/web/scripts/marks` (источники и дата в `sources.json`), остальные рисует `@web3icons/react`.
- Сырые снимки `docs/media/screens` больше не в git, их делает скрипт.
- Исправлено в панели: у стратегии с несколькими сетями иконки токенов искались в сети стратегии, а не самого токена (Home, Strategies, окно стратегии).

**Осталось**
- Та же ошибка с сетью есть в `holdings-table`, `token-readiness` и `basket-history`: в снимки они не попадают, не тронуты.

## 2026-12-27 — выпуск 0.3.1 (тег v0.3.0 не опубликован: релизный workflow не давал CI право `actions: read`): подключение ИИ с любого компьютера, прежняя раскладка, новое окно доступа (Claude Code)

Ветка `feat/connect-guide`. Схема базы и правила денег не менялись. Решение: ADR 0030, инструкция: `docs/CONNECT_AI.md`.

**Что сделано**
- Settings › Agents & API keys, «Connect your AI»: где работает ИИ, какой клиент, готовые строки с адресом владельца; шаги отмечаются сами. Код владелец всегда
  вводит руками: из списка ждущих нельзя ни подставить код, ни одобрить.
- Движок отдаёт свою командную строку: `/cli/diversify.tgz` (собирает `apps/web/pack-cli.ts`). Имя пакета `Diversify-CLI` с заглавными буквами нарочно: npm
  не даёт занять такое имя, иначе `npm update -g` поставил бы чужой пакет.
- По SSH уровень доступа ограничивает ключ diversify, а не компьютер: ИИ с терминалом может взять и SSH-ключ. Об этом сказано в панели и в инструкции, там же
  строка для `authorized_keys`.
- Раскладка всех страниц как до 21:9: колонка 1440 px, с 1536 px экрана 1600 px (`components/layout/frame.ts`). Других порогов для широких экранов нет.
- Окно доступа для приложения или агента собрано заново (`grant-form.tsx`): высота не меняется от уровня, пароль можно показать.
- `run --wait` снова дожидается покупки; введённые команды читаются в светлом терминале.
- README: запись терминала (`scripts/cli-demo/record.mjs`) и новые снимки всех экранов (`apps/web/scripts/capture-screens.mjs`), всё на тестовых данных.
- Текст выпуска на GitHub берёт из длинного раздела CHANGELOG только вступление: целиком он не помещается в предел GitHub.

**Осталось**
- Не проверено вживую: подключение по настоящему SSH, аккаунты ChatGPT и Claude, установка пакета на Linux и macOS.
- На Windows падают `gas-history` (2 теста) и 6 тестов MCP, как и раньше; `picker-liquidity:93` и `chain-comparison:7` изредка.

## 2026-12-26 23:18 — удаление без потери истории, проверка доступности по нажатию, широкий экран, быстрая база (Claude Code)

Ветка `feat/history-availability-wide`. Схема базы: v33 (`removed_at`, `erased_deposits`, `bridge_ops.arrival_erased`) и v34 (два индекса).
Правила денег и размещения не менялись.

**Что сделано**
- Удаление (ADR 0029): архивная стратегия больше не держит корзину и кошелёк, саму её можно удалить. Покупки остаются в статистике; стирать их
  вместе с кошельком — настройка в Settings › Mode & limits, по умолчанию выключена. У каждого отказа есть выход, таблица в ADR.
- Доступность токена проверяется по нажатию в строке или в карточке, вне очереди фоновых замеров. Просмотр списка ничего не проверяет.
- Tokens: страницы с номерами, 50/100/250/500 на странице, строка про обновление списков убрана. Все страницы используют ширину до 21:9.
- База: Portfolio, Analytics, Activity и Tokens читаются в 1,5–15 раз быстрее, Activity › Failed 39 с → 30 мс (синтетическая база за три года, ПК).
- `pnpm behavior` против `main`: движок ведёт себя так же во всех 43 прогонах, если зафиксировать `Math.random` (сдвинулся порядок случайных
  чисел); отличаются только новые колонки и поле `history`.

**Осталось**
- Покупки, стёртые прежними удалениями, не вернулись. Они могут быть в копиях базы, которые сервис делает перед обновлением схемы.
- Скорость проверки доступности на настоящих площадках и скорость базы на Pi не измерялись.
- 500 строк на странице заметно тяжелее 50. Home трижды запрашивает аналитику, Wallets делает по два лишних запроса на кошелёк
  (`docs/PERFORMANCE.md`).
- На Windows падают `gas-history` (2 теста) и 6 тестов MCP, как и на `main`. `picker-liquidity:93` изредка падает и на `main`.

## 2026-12-26 19:32 — `fix/live-delays`: поиск депозитов не упирается в лимит своего узла Solana (Claude Code)

Доделана работа от 2026-12-23. Правила денег, схема базы и API не менялись.

**Что сделано**
- Запросы в фоне к своему узлу: сканы депозитов 600 в час (запас 200), им никогда не отказывают, они реже начинаются
  (`scanPauseMs`, не больше 5 минут); остальная фоновая работа 200 в час (запас 60).
- Пауза действует, только если последний скан обращался к своему узлу. Пробуждение не отодвигает уже назначенный скан; новый кошелёк
  сканируется сразу.
- Симуляция двух часов отказа публичных узлов с тремя кошельками: депозит находится за 3–63 с, около 1430 запросов к своему узлу.
- EVM: во втором круге спрашиваются только узлы, которые не успели ответить.

**Осталось**
- На настоящем узле не проверялось, только на подставных.
- Ветки и копии от старых задач удалены на GitHub, на gitea и локально.

## 2026-12-26 18:37 — план из разбора веток: пункты 1, 3–6, 8, 9, 15, 16 (Claude Code)

Ветка `feat/branch-review-plan` (внутри `docs/branch-review`). Схема базы и правила размещения не менялись. API: новое необязательное поле
`laneUsage` в `GET /api/crosschain/capabilities`, убрана настройка `marketData.jupiterTokens` (старый MCP или CLI не прочтёт настройки
нового сервера: обновлять вместе).

**Что сделано**
- Деньги (3): ручная покупка и её повтор проходят, только если сумма и оценка комиссии помещаются в свободный остаток; запас хранится в
  `params.feeReserve`. Пересылка после покупки больше не ждёт монету, отложенную на неё же.
- Панель (4–6, 8, 9): лимиты переводов считает сервер; верное число у Unassigned; Failed без уже повторённых переводов; Continue у
  остановленного ручного перевода; предупреждение, если на кошельке получателя этой монетой никто не покупает.
- Движок: после трёх неудачных mint кнопка Continue действительно пробует снова (раньше сразу останавливалась).
- Relay (1): предупреждение без ключа, проверка ключа читает ответ так же, как движок.
- Документы приведены к коду (15), мёртвый код и 140 неиспользуемых текстов удалены (16).
- `pnpm behavior` против `main`: 14 из 15 сценариев совпали, в `caps` разница только в запасе на комиссию (сравнивали, вернув `jupiterTokens`).

**Осталось (найдено проверкой, не исправлено)**
- Запас на комиссию — оценка (150 тыс. газа × 1,3). Маршрут дороже или рост газа в очереди может взять разницу из монеты стратегий: при
  подписи это не проверяется.
- Покупка после перевода между сетями (`engine/bridge.ts`, `startBuy`) и повтор пересылки идут без проверки комиссии; так было и раньше.
- На Windows падают `gas-history` (2 теста, занятый файл базы) и 6 тестов MCP; на коде до этой ветки то же.

**Решает владелец**
- Ключ Relay до 2027-01-09 (Settings › Networks & keys); строка про него в `.env.example` остановит автодеплой, поэтому не тронута.
- Удаление 87 веток, релиз (2), пункты 7, 10–14, 17–19, картинки `docs/media`, на которые никто не ссылается: `buy-timing`, `withdraw-guard`.

## 2026-12-26 17:00 — разбор всех веток и промпты к плану (Claude Code)

Ветка `docs/branch-review`, PR не открыт. Только документы, код не менялся.

**Что сделано**
- Проверены 87 веток: все целиком в `main`, удалять можно каждую. Таблица, план и команда удаления: `docs/research/2026-12-26-branches.ru.md`.
- Промпт на каждый пункт плана: `docs/research/2026-12-26-branch-prompts.ru.md`.

**Что дальше**
- Ветки удаляет владелец: облачной сессии GitHub отвечает 403.
- Первым делом Relay (пункт 1): без ключа лимиты урезают с 2027-01-09.

## 2026-12-26 15:30 — Telegram, панель стратегий, список активов (Claude Code)

Ветка `claude/inspiring-babbage-u5tg7r`, PR не открыт. Деньги, правила размещения и схема базы не менялись. В API одно новое поле: `boundUsername`
в статусе Telegram.

**Что сделано**
- Settings › Notifications: бот и аккаунт показаны двумя строками, у каждой своя кнопка Change; смена аккаунта в один шаг; отчёты одним списком.
  Описание: `docs/design/telegram-settings.md`.
- Strategies и Baskets: один переключатель по центру, Tokens рядом кнопкой поиска, главное действие всегда на одном месте. Адреса страниц прежние.
  «Find an asset» переехал в фильтры корзин: это другая функция, не каталог токенов.
- Выбор актива: ликвидность в строке одним бейджем, числа и предупреждения в одном общем окне (`liquidity-details.tsx`: поповер, на телефоне
  шторка). Нажатие на бейдж не выбирает строку. Статусы, пороги, сортировка и запросы прежние.

**Важно**
- Аккаунт Telegram, привязанный раньше, показан номером, пока владелец не напишет боту или не нажмёт в нём кнопку.
- Проверено на данных dev mock, настоящий бот не подключался.

## 2026-12-25 19:00 — проход по всему репозиторию: скорость на длинной истории, надёжность, панель (Claude Code)

Ветка `claude/dazzling-heisenberg-914ysf` от релиза 0.3.0, открыт PR в `main`. Схема базы и контракты API не менялись.

**Что сделано**
- Сервер на истории в три года: сверка книг 0,6 с вместо 2,9 с и больше не держит движок; покупки тратят вдвое меньше процессора. Ответы 69
  запросов на чтение и сами книги на испорченной копии базы совпали со старым кодом.
- Деньги: отклонённый во время одобрения перевод больше не уходит; `--amount 0,25` в командной строке отправлял 25, теперь сумма с запятой
  не принимается; докупка газа продаёт самый дорогой в долларах токен.
- Надёжность: застрявший скан сети, очередь длиннее 200, конец месяца в ротации, слишком частые опросы долгого перевода, Telegram без ответа.
- Панель: 30 запросов вместо 484 на странице кошельков за одну пачку, остаток стратегии обновляется сразу, связь восстанавливается сама,
  один сбой проверки не стирает введённое, после обновления вкладка не остаётся пустой. Первая загрузка 0,85 МБ вместо 2,4 МБ.
- Исправления закрыты тестами; серверные и CLI проверены на старом коде: падают. `pnpm behavior c9efb8e HEAD --latency=none`: 9 из 15 сценариев
  совпали, в остальных разница только в записи «ключ использован» и в 1 мс паузе между сверками стратегий, таблицы денег те же. Числа: `docs/PERFORMANCE.md`; список: `CHANGELOG.md`, Unreleased.
- Сюда влит `main` от 25.12 (#135, #137, #138), всё перепроверено вместе с ним: конфликты в докупке газа, входе по ключу и страницах настроек решены
  в пользу обеих сторон; независимое ревью ничего, что мешает вливанию, не нашло.

**Важно**
- С реальными деньгами и настоящими сетями не проверялось: только тесты, симулятор и синтетическая база.

**Что дальше**
- Портфель и аналитика на такой истории всё ещё считаются около 0,3 с: `docs/PERFORMANCE.md`, «Left», пункты 4, 7, 8 и 9.
- Решение владельца: `amountForUsd` (`engine/prices.ts`) округляет до миллионной доли монеты; точнее нельзя сделать, не изменив лимиты
  хранилищ, которые владелец подписывает. `IntervalSchedule.atUtc` принимает `99:99`: строже значит изменить контракт API.

## 2026-12-25 17:00 — новое окно корзины (Claude Code)

**Что сделано**
- Окно Edit basket: одна строка на токен, справа панель итогов (сумма, сети, раунд, следующие покупки), подробности раскрываются под строкой.
  На 1440 × 900 видно 12 токенов вместо одного. Описание и макет словами: `docs/design/basket-editor.md`.
- Состояние окна в `use-basket-editor.ts`, причина в строке выбирается чистой функцией `row-status.ts`. Сервер и то, что сохраняется, не менялись.

**Можно вернуть, если не понравится**
- Сеть в строке: текст, смена в меню «⋯ › Other network…». Новая корзина открывается пустой. Полоса раскрашена по сетям. Нет «List / By chain».

**Что дальше** (задача 4 из описания, влито без неё по решению владельца)
- Телефон: сектор и сеть убрать в строку «Summary». Поиск по корзине и фильтр «need a look».
- Одна покупка показана двумя числами: в строке 0,05%, в подробностях 0,06%. Выяснить состав и оставить одно.
- Обрезанные пометки («not in t…»), «~< $0.01», длинный текст в панели и подробностях; неиспользуемые ключи переводов.

## 2026-12-25 — переводы между сетями дешевле и быстрее, корзины до 60 токенов, Backpack, план новых сетей (Claude Code)

**Что сделано**
- Переводы между сетями: пауза после возвратов Relay, перевод только если на той стороне хватит на покупку, одна транзакция с nonce на кошелёк,
  одно разрешение на монету. Стоимость маршрута считается по текущему газу; показанный минимум равен тому, что движок переведёт.
- Solana: лимит комиссии сверяется с транзакцией, которую подписываем. Допуск на SOL берётся из текущей аренды.
- BNB и Ethereum: одно пополнение на всю пачку (20 покупок из 20 вместо 16), KyberSwap платит сразу получателю, совет по часам дешёвого газа.
- Корзина до 60 токенов везде (`MAX_BASKET_ITEMS`). Сценарии «3 сети, 50+ токенов» стали тестами: `apps/server/test/scenarios`.
- Свойства сетей лежат в данных (`packages/shared/src/chains.ts`), правило кода не даёт писать имена сетей в логике.
- План новых сетей: `docs/design/new-chains.md`. Разборы: `lanes-faster-cheaper.md`, `solana-cheaper-buys.md`, `evm-cheaper-buys.md` там же,
  замеры в `docs/research/2026-12-24-*.md`.

**Важно**
- **Нужен ключ Relay до 2027-01-09**: без ключа запросы урежут, 2027-02-23 адрес `/quote/v2` отключат, и переводы встанут.
- С настоящими деньгами ничего из этого не проверялось. KyberSwap с чужим получателем проверен симуляцией живых сборок.
- Если пополнение монеты на комиссии (не больше 15%) не дотягивает до порога старта, депозит ждёт с причиной. Раньше пополнялся понемногу.
- Стратегия с порогом считает сумму, которая дойдёт: депозит ровно на порог ждёт следующего.

**Решено 2026-12-25** (владелец поручил выбор агенту; к каждому решению ADR)
- Взаимозачёт долгов по всем сетям стратегии, USDT против USDC, пока два источника цены подтверждают отклонение не больше 0,25% от $1
  (ADR 0028). Работает сразу. Второй источник, DefiLlama, проверен только на подставных ответах: из песочницы он недоступен.
- «auto» покупает меньше токенов, но крупнее: комиссия покупки до четверти лимита (ADR 0024). На $10 в день и 55 токенов комиссии 1,04% -> 0,63%,
  зато веса дольше сходятся: до 17 дней без покупок на BNB, до 20 на Ethereum. Кому нужна вся корзина сразу, ставит «все».
  С включённым выравниванием весов счёт токенов прежний: без учёта долгов лёгкий токен мог не купиться никогда (нашло ревью).
- Ожидание дешёвого газа Ethereum до 12 часов, настройка стратегии, по умолчанию выключено (ADR 0025).
- Возврат аренды пустых счетов Solana, «Настройки › Режим и лимиты», по умолчанию выключено, включает только владелец (ADR 0026).
- Backpack Securities на Solana, 78 токенов: движок их не выбирает и не советует, в корзину их добавляет владелец (ADR 0027).

**Не делаем**
- Base: выгода около цента с покупки на $10 и только при депозитах прямо туда. План готов.
- Деньги в сети, которую корзина покинула, остаются под мастер-паролем.
- Меньше подтверждений Ethereum, две покупки в одной транзакции Solana, Robinhood Chain (только USDG, нарушает правило 3).

**Вопросы владельцу**
- При включённом выравнивании весов и малых депозитах прежний счёт (ADR 0016) тоже изредка год не покупает самый лёгкий токен: 8 из 80 случайных корзин
  с токеном на 1%. Так было и раньше. Менять?
- bStocks движок советует, а Backpack нет, хотя оба эмитента не доверенные. Сделать bStocks такими же?

**Что дальше**
- Не построено из планов: отметки «Not built» в документах выше.
- `test/solana/deposit-watch.test.ts` («finds it as soon behind a URL…») под нагрузкой изредка падает, около 1 раза из 100, на `main` тоже: депозит найден за
  12-13 с вместо 8. Причина не найдена; ожидание ответов в тесте (`untilFound`) на это не влияет.

## 2026-12-25 00:30 — ввод кода по ячейкам (Claude Code)

**Что сделано**
- Все три кода (терминал, агент, первый вход) вводятся одним полем: `components/ui/code-input.tsx`, правила в `lib/code-entry.ts`, описание в
  `components/ui/README.md`.
- Полный код агента или терминала проверяется сам. Вставить можно и строку или ссылку целиком. Раскладка не важна.
- Код стоит по центру карточки и окна. Кнопка «Далее» видна, только когда код сам не уйдёт: из ссылки, после отмены, при сбое сети.
- Тексты настроек короче. У переключателей и полей нет рамки фокуса, только лёгкий тон (`components/ui/README.md`). Меню аккаунта компактнее.
- «Терминал» показывает те же два шага, что и подключение агента. После подтверждения вместо всплывающего сообщения строка на месте поля.

**Важно**
- Сервер не менялся. Код из ссылки на терминал по-прежнему ждёт кнопки, мастер-пароль спрашивается там же, где раньше.
- **Не проверено:** ввод на настоящих iPhone и Android.
- **Выкладка:** сторож на Pi (`/data/build/diversify-watch.sh`) сам ставит `main` после зелёного CI. Сервер перезапускается, хранилище нужно открыть.
  В этом выпуске изменён `.env.example`: по записи от 2026-12-22 12:25 скрипту выкладки в таком случае нужен `FORCE=1`. База переходит на v32.

## 2026-12-24 23:30 — новый раздел настроек (Claude Code)

**Что сделано**
- Настройки: левое меню с поиском (`/`, Ctrl+K), обзор и 10 страниц. На телефоне вместо меню список разделов с их состоянием.
- Карта раздела одна: `apps/web/src/features/settings/settings-map.ts`. Из неё берутся меню, поиск, содержание страницы и переезд старых адресов.
- Новые имена: «Интеграции» → «Агенты и API-ключи», «Подключения» → «Сети и ключи», «Торговля» разделена на четыре страницы. Сообщения движка,
  терминала и инструкции называют их так же. Старые ссылки работают.
- Каждый блок сохраняется отдельно и показывает прежнее значение. Обзор называет узел, который не отвечает.

**Важно**
- Правила о деньгах не менялись: боевой режим, лимиты и пароль подтверждаются как раньше. На сервере изменились только тексты.
- **Не проверено:** панель сохранения внизу экрана на настоящем iPhone. `e2e/real/owner.spec.ts` поправлен, но не запускался.

## 2026-12-24 21:00 — ChatGPT и Claude из интернета (Claude Code)

**Что сделано**
- Отдельный публичный вход для MCP (`--door`, служба `mcp-public`). По умолчанию выключен. Панель и движок наружу не выходят. Решение: ADR 0023.
- Три пути: Tailscale Funnel (дома, без белого IP), Caddy (белый IP и домен), туннель OpenAI (только ChatGPT). Шаги: `docs/HOSTED_APPS.md`.
- Вход приложения: одноразовый код из «Агентов и API-ключей». Ключ «для интернета» всегда со сроком до 90 дней и своими лимитами; другие ключи вход не принимает.
- Миграция v32: `api_keys.remote`.

**Важно**
- **Не проверено:** настоящие аккаунты ChatGPT и Claude, Funnel, сертификат, образ туннеля OpenAI, сборка образа Docker.
- Пускают ли тарифы Plus и Pro свой MCP-сервер, неясно: страницы OpenAI расходятся.
- Адреса возврата и id обоих приложений зашиты в `packages/shared/src/hosted-clients.ts`. Если вход перестал работать, сверить их первыми.

**Что дальше**
- Владелец пробует один путь на своём аккаунте. C1 (траты без вопроса в пределах лимитов ключа, ADR 0022) ждёт ответа.

## 2026-12-24 19:30 — ключ агенту по коду, `diversify agent setup` (Claude Code)

**Что сделано**
- Шаг 4 из `docs/design/connect.md`: `diversify connect` показывает код, владелец подтверждает его в «Интеграциях», выбирает уровень и лимиты. Ключ никто
  не копирует. По умолчанию просит `full`; для него нужен мастер-пароль.
- `diversify agent setup claude-code`: ключ, MCP и skill одной командой. Правило «не спрашивать перед каждым инструментом» только печатает.
- Из оболочки агента: ожидание 50 секунд, код выхода 75, повторный запуск продолжает с тем же кодом (`pending.json`).
- `get_permissions` и `status` говорят, что помешает потратить: закрытое хранилище, аварийная остановка, исчерпанный лимит.

**Важно**
- Прав у ключей не прибавилось. Боевой режим, переводы между сетями, новые адреса и лимиты остаются за владельцем.
- Разбор: `docs/design/agent-access.md`. Ключ `full` уже может всё нужное; останавливает агента правило «спроси перед каждой тратой».
- Не проверено: macOS, Windows, клиенты кроме Claude Code, полная сборка образа Docker.

**Открытый вопрос**
- C1: разрешать ли ключу действовать самому в пределах своих лимитов, без вопроса на каждую трату (ADR 0022)?

## 2026-12-24 17:00 — подключение без туннелей: `diversify mcp add` (Claude Code)

**Что сделано**
- Разбор и решение: `docs/design/connect.md`. Публичный адрес нужен только веб-чату и панели на телефоне; остальное тормозили установка и ручной ключ.
- `diversify mcp add <клиент>`: спрашивает ключ один раз, в настройках клиента его нет. Claude Code подключается сразу, для пяти других печатает, что вставить.
- Клиент на другом компьютере: `diversify mcp config <клиент> --via-ssh me@server`. Новых открытых портов нет.
- `bin/diversify`: одна ссылка вместо функции с путём. На машине с Docker без Node команда работает внутри контейнера (новый том `diversify-cli`).
- Карточка в «Интеграциях» показывает эти команды.

**Важно**
- Старые подключения работают без изменений. MCP не принимает сохранённый вход владельца, только ключ.
- SSH-ключ другого компьютера без строки для `authorized_keys`, которую печатает команда, может запускать что угодно от имени пользователя.
- Не проверено: macOS, Windows, клиенты кроме Claude Code, полная сборка образа Docker.

**Открытые вопросы** (таблица в конце `connect.md`)
- Доступ к MCP извне для веб-чата, публикация в npm, панель на телефоне.

## 2026-12-24 16:00 — релиз 0.3.0 (Claude Code)

**Что сделано**
- Стабильный 0.3.0 по решению владельца: версия во всех `package.json`, `CHANGELOG.md`, `UPGRADING.md`.
- Проверено обновление настоящих данных: базы, созданные v0.2.0 и v0.3.0-rc.2, открываются (схема 31), хранилище разблокируется, ключ и
  стратегия на месте, новая покупка на симуляторе проходит. Копию базы движок делает сам.

**Важно**
- С реальными деньгами эта версия не проверялась.

**Что дальше**
- Ошибки исправляются в 0.3.1: тег не переносится. Имена `ACCRUE_*` убираются в 0.4.0.

## 2026-12-24 13:00 — схемы README рисует код (Claude Code)

**Что сделано**
- Три схемы вместо старой картинки и двух блоков mermaid: как всё работает, путь одной покупки, боевой режим. Светлая и тёмная, фон прозрачный.
- Генератор `scripts/diagrams` (по файлу на схему), команда `pnpm diagrams`: пишет SVG и их места в README вместе с описанием для незрячих.
- Сети, биржи и уровни прав ключа берутся из `packages/shared`. Текст, который не влезает в свою карточку, останавливает рисование.
- CI (`pnpm diagrams --check`) падает, если схемы отстали. Остальные тексты и шаги покупки правятся руками: правило в `AGENTS.md`.

**Что дальше**
- Mermaid остался в `docs/ARCHITECTURE.md`, `docs/CHAIN_LANES.md`, `docs/CROSS_CHAIN.md`, `docs/AI_AGENTS.ru.md`, `CONTRIBUTING.md`, `apps/mcp/README.md`.

## 2026-12-24 12:00 — восемь направлений платформы для агентов собраны и проверены вместе (Claude Code)

Ветка `claude/gracious-darwin-lasauy`, вливается в main по слову владельца.

**Что сделано**
- Команда `diversify`: настройка файлом (`export-setup`, `plan`, `apply`), `check` для cron, профили, `--csv` и `--ids`, `docs/CLI.md`.
- MCP по HTTP рядом со stdio, `check_basket`, `get_portfolio_history`; у каждого запроса свой ключ.
- Границы одного ключа (ADR 0020, миграция v31): стратегии, дневные лимиты покупок и отправок, срок.
- Расписания по календарю (ADR 0021): дни недели, несколько раз в день, часовой пояс.
- Покупки: разрешение на обмен одно на пачку, счета Solana читаются пачкой, комиссия пачки видна в истории; газ маршрута, который показала
  последняя котировка, учитывается в плане (6 часов, не больше 4 обычных обменов). Числа: `docs/PERFORMANCE.md`, правила: `docs/FEES.md`.
- Маршруты сервера разложены по файлам, исправлены ошибки из разбора.
- Сквозная проверка `apps/server/test/agent-journey.test.ts`: агент с ограниченным ключом проходит от пустого движка до двух покупок
  через MCP по HTTP и через командную строку, на симуляторе.

**Важно**
- Независимое ревью прав нашло два обхода границ ключа (общий кошелёк двух стратегий; нет повторной проверки после ожидания). Исправлено с тестами.
- Ревью денег по покупкам: потерь нет, шесть замечаний исправлены с тестами (покупка отклонялась после оплаченного разрешения, мелкие доли зависали).
- Тест со случайным порядком шагов нашёл ошибку старше этой работы: разрешение, которое сочли просроченным, а оно прошло, вело сразу к сохранённому
  обмену, и две покупки могли рассчитывать на одни деньги. Сейчас ни одна сеть так не работает (только с параллельными покупками и разрешениями сразу).
- Порог покрытия `apps/mcp` держится только на том, что работает внутри теста: сервер HTTP в отдельном процессе в покрытие не входит.
- Старые MCP и CLI не читают стратегию с календарём: обновлять вместе с сервером.
- Известные пробелы: два правщика одной стратегии перезаписывают друг друга; ключ с границами, выключивший стратегию на общем кошельке, сам её не
  включит; пропущенные депозиты, зачисленные при включении стратегии ключом, в его лимит не входят.

**Что дальше**
- Предложения агента с проверкой согласия на сервере (ADR 0018), версия при правке стратегии, журнал по ключу:
  `docs/research/2026-12-24-ai-agents.ru.md`.
- Быстрее без нового кода: `DIVERSIFY_PARALLEL_LEGS` и `DIVERSIFY_SWEEP` с ключом Jupiter и своим узлом Solana, включает владелец.

**Открытые вопросы**
- Решения владельца: таблица в конце `docs/design/agent-platform.md`.

## 2026-12-24 10:20 — слияние #83, #128, #129, #131, #132 и план платформы для агентов (Claude Code)

**Что сделано**
- Пять открытых PR собраны в одно дерево, проверены вместе и влиты. Конфликты были в `HANDOFF.md`, `api/http.ts`, `api/routes-admin.ts`, lock-файле.
- Красный `server (3)` в #132: тест ждал монету без цены, а в CI настоящий сервис цен её давал. Тесты сервера больше не выходят в сеть
  (`test/no-network.setup.ts`); `wait-records` и два теста `wallet-pool` на Node 24 исправлены.
- CI называет упавший серверный тест в журнале и запускается вручную: `gh workflow run ci.yml --ref <ветка>`.
- Список исключений правил кода записан заново один раз: #128 и #132 писались рядом с #131.
- План: `docs/design/agent-platform.md`.
- README описывает команду `diversify` и агентов заново; как всё устроено одним документом: `docs/AI_AGENTS.ru.md`; чего не хватает и что делать
  дальше: `docs/research/2026-12-24-ai-agents.ru.md`.

**Что дальше**
- Восемь направлений плана, затем общая проверка и независимое ревью прав и денег.

**Открытые вопросы**
- Решения владельца: таблица в конце `docs/design/agent-platform.md`.

## 2026-12-24 06:37 — `feat/cli-input`: ввод стал короче: имена, подсказки, ползунки, Tab (Claude Code)

Стоит на `feat/cli-mascot-art`.

**Что сделано**
- Имя вместо id и короткие команды, и в обычной оболочке: `diversify run "Weekly mix"`, `diversify history 90d`, `--slippage 1.5` в процентах.
- Серая подсказка продолжения строки: Tab или → принимает, Enter не принимает никогда. Пустая строка предлагает следующий шаг.
- Стрелки вместо набора: уровни прав, комиссии и риска, проценты, лимиты в долларах, доля от свободного остатка. Веса корзины правятся на одном экране.
- Tab в bash, zsh и fish: `diversify completion`.
- Размеры окна: тест на все экраны от 20 до 200 колонок и от 10 до 50 строк.

**Важно**
- По части имени ничего не выбирается: только целое имя, а два одинаковых отклоняются с их id.
- Два независимых ревью нашли 24 ошибки, все исправлены с тестами. Главные: имя стратегии с `$(...)`, подставленное по Tab в bash внутри кавычек,
  выполнилось бы как команда; имя, набранное целиком, Enter подменял более длинным; подстановка имени стирала `--dry-run`; стратегия с именем
  `--yes` (и хвост имени «Weekly --yes» после Tab) становилась согласием; серая подсказка повторяла фразу включения боевого режима; доли считались от всего остатка вместе с деньгами стратегий.
- Покрытие `apps/mcp` было ниже порога CI (строки 84,7% при 88,5%), задание `web` падало. Добавлены тесты таблиц, настоящего терминала, списков
  и запросов команд владельца; теперь 89,8%, порог поднят.
- В CI на `4d26e22` падали и `server (3)`, `server (6)`: какие тесты, из журнала не видно (`--reporter=blob`), локально обе части проходят.
- Введённое число Enter не дополняет: раньше `--limit 3` превращалось бы в 30, это поймано на живом экране, есть тест.
- Разбор схемы команды запоминается: без этого каждая клавиша в `/update-strategy` считалась заметно дольше.
- Псевдоним (`alias`) в zsh не даёт дополнения, поэтому в README теперь функция.
- Код: `short.ts`, `resolve.ts`, `words.ts`, `completion.ts`, `ui/scales.ts` (шкалы полей), `ui/dials.ts` (виджеты).

## 2026-12-24 05:00 — `feat/cli-mascot-art`: маскот перерисован, с лицом и характером (Claude Code)

Стоит на `feat/cli-mascot`.

**Что сделано**
- Новый рисунок: 10×4 знака вместе с пометками (было 8×4), те же 5 строк первого экрана. Глаза с бликом, рот, щёки, руки, свет и тень.
- 22 настроения вместо 17. Новые: читает ответ, смотрит в меню, прячет глаза от секрета, встаёт после ожидания, кивает одной покупке (танец только
  за всю корзину). Лупа при проверке, перо при подписи. При частичной неудаче танца нет.
- Движение по дорожкам для каждой части тела, переходы без скачка, шаг в 50 мс не дёргает.

**Важно**
- Ревью нашло и ошибку старше маскота: `/watch` не показывал уже идущую покупку, а после повтора, обмена или вывода экран писал
  «Nothing was started», хотя операция шла. Исправлено с тестами: откладывается в сторону только то, что шло до ещё не отправленной команды.
- Повтор, удавшийся в корзине с другой неудачей, теперь «Partly done», без танца.
- Код: `mascot-body.ts` (части тела и цвета), `mascot-clips.ts` (настроения), `mascot.ts` (время и переходы). Таблица в `docs/design/cli.md`.
- В знаке терминала не больше двух цветов: новая поза, где их три, не пройдёт тест. Второй тест следит, чтобы все настроения отличались и без цвета.
- При вопросе о деньгах маскота нет намеренно.

## 2026-12-24 04:30 — `feat/cli-mascot`: маскот в терминале, шапка уходит с первой командой (Claude Code)

Стоит на `feat/cli-live`.

**Что сделано**
- Маскот: самостоятельный компонент `apps/mcp/src/cli/ui/mascot.ts`, 8×4 вместо исходных 16×7 (ровно вдвое меньше, пропорции те же, тест
  сравнивает с оригиналом). 16 настроений: ищет цену, проверяет, подписывает, отправляет, ждёт сеть, радуется, огорчается, спит.
- Первый экран: 5 строк без рамки, исчезает с первой командой или новостью, `/clear` возвращает. Режим и вход всегда под строкой ввода.
- Руководство для агентов: сначала монеты на комиссии, потом депозит; `ending: nothing` не значит «куплено».

**Важно**
- Решение владельца: маскот маленький, имени у него нет, движется только при событии. Есть тесты.
- Независимое ревью: 9 замечаний, исправлены, главные с тестами. Главное: окно, ставшее ниже, теряло строки под курсором (в том числе у вопроса
  с подтверждением); набранное во время финала пропадало; «Done» показывалось, когда часть покупок не удалась.

**Что дальше (нашёл пробный прогон агента, сторона движка)**
- `preflight-strategy` говорит «No blocker» при нуле монет на комиссии; у ошибки «Not enough MOCK for network fees» только общий код
  DVF-GEN-000; пополнение комиссий не может начаться с нуля; `simulate-deposit` отвечает `simulated: false`.

## 2026-12-24 03:30 — `feat/cli-live`: покупка в прямом эфире и CLI для AI-агентов (Claude Code)

Стоит на `feat/cli-owner`.

**Что сделано**
- `diversify watch` и `/watch`: каждая покупка и отправка по шагам (котировка, проверка, подпись, отправка, подтверждение), причина ожидания.
  После команды, начавшей покупку, экран открывается сам. Для программ `--jsonl`, для ожидания итога `--wait` и `--until-done`.
- `diversify guide` (`--skill` для Claude Code): как агенту искать токены, собирать корзину, настраивать стратегию и вести покупку. Каждая строка
  руководства проверяется тестом по настоящим схемам. `commands <слова>`, `help <команда> --json`, `--pick`.
- Таблицы вместо сплошного текста, подтверждение словами (сам запрос по `d`), отсчёт времени и копирование адреса при входе.

**Важно**
- Решение владельца: движется только то, где что-то происходит. Главный экран, блокировка и ожидание неподвижны (есть тест).
- Состояние берётся из ленты и трассы движка; поток событий лишь подсказывает, когда перечитать.
- Код 5 у `--wait` значит «принято и ещё идёт» или «не удалось досмотреть»: команду не повторять, смотреть `watch`.
- Независимое ревью: 21 замечание, исправлены с тестами. Главное: ответ после отправки не теряется и не похож на «ничего не сделано», чужие
  покупки не считаются своими, одобрение по id показывает сумму и адрес.

**Что дальше**
- AI PR 8 `check_basket` (проверка корзины до сохранения), PR 4 (замер агентов, тратит подписку). CLI: `--csv`, автодополнение, сборка одним файлом.

## 2026-12-24 02:00 — `feat/cli-login` и `feat/cli-owner`: терминал с правами владельца и свой интерфейс (Claude Code)

Стоит на `feat/portfolio-history`. Решение владельца №1 из `docs/design/cli.md` изменено: CLI может всё, что может владелец, после входа.

**Что сделано**
- `diversify login`: код подтверждается в панели мастер-паролем (Settings > Account > Terminal) или вход по API-ключу. Файл 0600.
- Около 75 команд владельца сверх инструментов MCP: вывод, обмен, боевой режим, кошельки, хранилище, ключи; `api` для любого запроса.
- `diversify` без команды: меню `/`, выбор по именам, вопрос перед каждым изменением, режим плана, новости движка (`apps/mcp/src/cli/ui/`).
- Два независимых ревью (безопасность входа и интерфейс); замечания исправлены с тестами.

**Важно**
- API-ключ любого уровня по-прежнему не включает боевой режим и не двигает деньги между сетями: это решает сервер.
- Открытое хранилище не заменяет вход: иначе вывести деньги мог бы любой, кто достучался до порта.
- Сессию из файла может взять любая программа того же пользователя, агент с терминалом тоже. Агентам давать ключ.

**Что дальше**
- PR 3 CLI (`--jsonl`, `--csv`, `--pick`, `--wait`, `events --follow`), затем PR 4 AI (замер).

## 2026-12-24 00:40 — `feat/portfolio-history`: портфель за период для агента (Claude Code)

Стоит на `docs/agent-workbench` (дизайн-док) поверх `feat/portfolio-totals`.

**Что сделано**
- `get_portfolio_history`: результат за период отдельно от внесённых денег, по активам, стратегиям, видам и сетям. Суммы групп сходятся с общей.
- `GET /api/portfolio?groupBy=…&days=…` отдаёт результат групп; считает `buildPortfolio`. Годовая доходность (XIRR) от 180 дней.
- Независимые ревью PR 2 и PR 3: 17 замечаний. Главное исправлено с тестами: неизвестная стоимость не становится числом, ответы не теряются
  при закрытии stdin, ключ вычищается из ошибок ресурсов.

**Что дальше**
- Ревью этого PR; затем PR 4 (замер) и PR 6 (история любого актива).

**Открытые вопросы**
- Решения владельца: конец `docs/design/agent-workbench.md` и `docs/design/cli.md`.

## 2026-12-23 23:50 — `feat/portfolio-totals`: одна прибыль в панели, Telegram, API и MCP (Claude Code)

Стоит на `feat/mcp-sdk-v2`.

**Что сделано**
- `/api/analytics` исправлен на месте: суммы считает модель портфеля (`boughtSince` + `rollup`). Раньше вложенное складывалось по всем
  стратегиям, а стоимость только по тем, где у каждой монеты есть цена.
- `get_portfolio` берёт суммы из `GET /api/portfolio`; монеты без цены названы, тестовые сделки не складываются с настоящими.
- `preview_next_split` считает по несохранённой корзине; правило 2 для агента требует согласия на правку корзины включённой стратегии.
- Таблицы README MCP сверяет тест: не хватало 34 инструментов.

**Что дальше**
- PR 4: сценарии и замер, как агент справляется сейчас.

**Открытые вопросы**
- `apps/server/test/wallet-pool.test.ts`: два теста падают на Node 24 и проходят на 26 (undefined в параметре SQLite), а `engines` разрешает 24.
- `lanes/wait-records.test.ts`, «reads the same after a restart», падает в облачном контейнере и без этих правок: после перезапуска там нет
  цены USDC, похоже из-за закрытой сети.

## 2026-12-23 22:30 — `feat/mcp-sdk-v2`: MCP на SDK v2, лишний аргумент отклоняется (Claude Code)

Стоит на `feat/cli`.

**Что сделано**
- Сервер отвечает по протоколу 2026-07-28 и по прежним версиям: выбирает первое сообщение клиента. Проверено настоящим процессом по stdio.
- Неизвестный аргумент инструмента отклоняется с кодом и списком допустимых. Раньше `enabled: true` в `create_strategy` молча терялся.

  То же для полей внутри вложенных объектов (`gasTopUp`, `items`).

**Что дальше**
- PR 3: итоги портфеля по одной модели.

**Открытые вопросы**
- Нет.

## 2026-12-23 22:10 — `feat/cli`: команда `diversify` в терминале, PR 1 из 6 (Claude Code)

**Что сделано**
- `apps/mcp/src/cli.ts`: каждый инструмент MCP сразу команда. `--json` равен ответу MCP, `--dry-run` показывает запрос и что изменится,
  коды выхода для скриптов. Остановка и выключение без вопросов, правки просят `yes` или `--yes`, траты закрыты (решение 1).
- Патч-прототип в репозиторий не попал: написано заново по описанию, на каждый из его восьми недостатков есть тест.
- MCP: запись, которая не дошла до движка (соединение не открылось), теперь `retryable: true`. Потерянный ответ по-прежнему нет.
- Проверено на симуляторе: 60 команд чтения ключом `read` против ответов MCP, остановка ключом `control`, выключенный движок, неверный ключ.

**Что дальше**
- PR 2–6 по `docs/design/cli.md`: профили и `login`, форматы, короткие команды и `check`, документация, сборка.
- `help` занимает 0,28 с при цели 0,2: загружать реестр по необходимости (PR 4).

**Открытые вопросы**
- Четыре решения владельца в конце `docs/design/cli.md`; пока действуют варианты по умолчанию.

## 2026-12-23 23:55 — `claude/intelligent-wozniak-fo04tg`: чистка кода, страховка и волна A (Claude Code)

Поведение не менялось. План, числа и решения: `docs/design/refactoring.md`.

**Что сделано**
- Страховка: снимки HTTP, MCP и базы (`test/contracts`), сравнение двух версий на 15 сценариях (`pnpm behavior`), замер скорости
  (`pnpm speed`). Проверена намеренными ошибками.
- Импорты: циклов при выполнении нет ни на сервере (было 84 предупреждения), ни в панели (8), нижние слои не знают о движке. Общее из `http.ts`
  переехало в `api/request.ts`, свободный остаток кошелька в `engine/residuals.ts`.
- Удалены 6 компонентов панели, 32 экспорта и `next-themes`.
- Правила в CI: циклы, слои, сложность и длина функций, места подписи (`test/code-rules`).

**Что дальше**
- Волна B: `routes-strategies.ts`, потом действия отдельно от HTTP. Начинать после слияния этой ветки.

**Открытые вопросы**
- Тест `wait-records.test.ts` «reads the same after a restart» падает там, где нет сети; в CI проходит. Записан в «Found», не исправлен.


## 2026-12-23 23:30 — `fix/trusted-prices`: цена с DEX считается только подтверждённой (Claude Code)

**Что сделано**
- Причина TSLAB по $2 725 687: пул Uniswap v4 из 0,0000006 TSLAB и неизвестной монеты DDD, который DexScreener отдал единственной парой
  токена. Код принимал её за самую глубокую, не смотрел на вторую монету и не сверял цену. Контракт, decimals и multiplier верны. Больше
  чем вдвое ошибались 127 токенов из 1 554 проверенных.
- Правило одно для всех токенов (`packages/shared/src/price-trust.ts`, ADR 0017): пул и независимый источник (цена акции × акций в токене,
  CoinGecko, DefiLlama) должны сойтись. Не сошлись: цены нет, есть статус (`market.priceCheck`), покупка ждёт. Пишет цену одно место:
  `TokenCatalog.refreshMarket`.
- Раздельно: цена акции, цена DEX, котировки покупки и продажи, оценка позиции (`pricing`, `priceBasis`). Панель, MCP, украинский перевод.
- Миграция v30 обнуляет старые непроверенные цены и удаляет дневные цены, записанные из них. Операции, деньги и настройки не тронуты.
- Замеры: `docs/research/2026-12-23-price-sources.md`.

**Что дальше**
- Ondo на EVM не публикует число акций в токене: у таких токенов после сплита цена держится на DefiLlama и пулах.

**Открытые вопросы**
- Ложная цена против стейблкоина с $1 000 настоящих денег с обеих сторон и без других источников пройдёт как `pool_only`.

## 2026-12-23 12:55 — `feat/segmented-control`: один переключатель во всей панели (Claude Code)

**Что сделано**
- `components/ui/segmented-control.tsx` переписан: дорожка без рамки, плашка без тени плавно едет к выбору, ширина `content` / `full`,
  длинный ряд прокручивается внутри себя. На него переведены все переключатели «одно из нескольких»: портфель, стратегии, корзины
  (сеть), выбор токенов (сеть), кошельки, фраза восстановления, настройки, ширина блоков главной. Меню аккаунта носит тот же вид.
- Не тронуты намеренно: вкладки с подчёркиванием, чипы-фильтры (в том числе темы ETF и тестовые сети), карточки с описанием.

**Что дальше**
- Ничего обязательного.

**Открытые вопросы**
- Нет.


## 2026-12-23 12:00 — `feat/telegram-portfolio`: портфель в боте считается верно и виден целиком (Claude Code)

Стоит на `feat/portfolio` (ветка влита сюда): сначала в main идёт она, потом эта.

**Что сделано**
- Ошибка: `analytics().totals` складывал затраты всех стратегий, а стоимость только тех, где цена есть у каждой монеты. Одна монета без
  цены убирала из стоимости всю стратегию, и портфель выглядел убыточным. Бот больше не читает `analytics()`: портфель, картинка,
  карточка дня и экран стратегии считаются той же моделью, что страница портфеля (`engine/portfolio.ts`). Актив без цены держит
  последнюю известную и помечен `*`; покупки без известной суммы не считаются, и сказано, сколько их.
- Кнопка «All N assets» показывает все купленные активы таблицей (Rich Message, Bot API 10.1). Если Telegram её не принимает, тот же
  список уходит текстом; если список не помещается, написано, сколько активов не вошло.

**Что дальше**
- MCP (`get_portfolio`, `get_analytics`) ещё берёт `totals` из `GET /api/analytics`, где эта ошибка осталась: перевести на ту же модель.
- Ссылка из бота на страницу портфеля: сервер не знает своего адреса снаружи, нужна настройка.
- Проверить таблицу в настоящем Telegram: пока только подставной и сверка полей со справочником Bot API 10.5.

**Открытые вопросы**
- Нет.
## 2026-12-23 11:49 — `feat/portfolio`: страница «Портфель» по всем купленным активам (Claude Code)

**Что сделано**
- Новая вкладка `/portfolio`: сколько стоит сейчас и сколько вложено, прибыль, комиссии сети; график стоимости или прибыли по дням с
  периодами; таблица активов (доля, вложено, цена и средняя цена покупки, прибыль) с раскрытием в график цены и точки покупок;
  распределение по стратегиям, типам и сетям; что дало результат. Настоящие и тестовые сделки не складываются.
- Расчёт чистый и общий (`packages/shared/src/portfolio.ts`): средняя цена, продажи через Convert, оставленные стейблкоины. API:
  `GET /api/portfolio`, `GET /api/portfolio/asset`.
- Цены по дням хранятся в базе (миграция v29, только добавляет таблицы), их раз в день приносит DefiLlama (`market/price-history.ts`).
- План, определения и ограничения: `docs/PORTFOLIO.md`. Независимое ревью пройдено, важные замечания исправлены.

**Что дальше**
- Из плана: доходность XIRR, сравнение с покупкой одной суммой, вложения по месяцам, инструмент MCP. Бот Telegram переходит на
  `portfolio()` и `rollupBy()` в ветке `feat/telegram-portfolio`.

**Открытые вопросы**
- Виджеты Home («Что в портфеле», «Лидеры») считают только покупки за 30 дней и берут сеть стратегии, а не сеть покупки. Не менял.

## 2026-12-23 11:16 — `feat/telegram-ui`: бот стал одной панелью, картой дня и редкими оповещениями (Claude Code)

**Что сделано**
- Раньше каждое событие было отдельным сообщением. Теперь в чате: одна панель с картинкой портфеля, которую правят кнопки
  (`notify/telegram-chat.ts`); одна карточка на день со всеми депозитами, покупками и переводами; отдельное сообщение только когда
  нужен владелец, и оно само закрывается, когда причина ушла.
- Экраны и тексты: `telegram-screens.ts`, `telegram-format.ts`; данные для них: `telegram-views.ts`. Картинку рисует сам сервер
  (`raster.ts`, `portfolio-card.ts`), без новых зависимостей; контуры букв в `glyphs.json` собирает `scripts/build-bot-glyphs.mjs`.
- MCP: `ask_owner` и `get_owner_answer`. Агент с ключом `control` задаёт вопрос с кнопками в Telegram; ответ на сервере ничего не разрешает.
- Уведомления о безопасности остались отдельными сообщениями, бот их не правит и не удаляет. Кнопки старых сообщений работают.
- После двух независимых ревью (код и безопасность): имена токенов, стратегий и ключей не могут стать ссылкой, командой или лишней
  строкой в сообщении бота; новое оповещение не стирает то, что ещё не решено; повторная экстренная остановка не шлёт сообщений;
  очередь не доходит до отвязанного чата.

**Что дальше**
- Посмотреть на живом боте: до сих пор проверено только на подставном Telegram, не на настоящем Bot API и не в приложениях.

**Открытые вопросы**
- Нет.
## 2026-12-23 12:30 — `fix/live-delays`: покупки, депозиты и подтверждения не ждут зря (Claude Code)

**Что сделано**
- Solana: несколько отказов 429 сразу считаются одним лимитом (раньше узел отключался на 30 с и дольше); лимит одного метода не
  останавливает весь узел; отправки на свой узел идут не чаще раза в 1,1 с; покупка после 429 без срока ждёт 15 с, а не 30.
- Поиск депозитов берёт у своего узла не больше 2 запросов в секунду и 600 в час, и ждёт короткий лимит вместо отказа.
- BNB и Ethereum: зависший узел стоит 2 с один раз в минуту, а не 10–20 с на каждый запрос. Проверка квитанции не изменилась.

**Что дальше**
- Слияние (перезапуск закроет хранилище), затем живая покупка 20 токенов и сравнение с 4 мин 46 с.

**Открытые вопросы**
- Включать ли `DIVERSIFY_SWEEP`: в симуляции доставка 20 токенов за 33–37 с вместо 93–95 с.

## 2026-12-23 09:05 — `release/ci-speed`: проверки GitHub быстрее; что стоит на сервере (Claude Code)

**Что сделано**
- На сервере `ceb003f` (06:25): маленькие копилки (#112), учёт оставленных SOL (#113), открытые замечания (#114), очередь
  подписанного (#115), свой узел RPC для покупок (#118), проверки первой отправки и быстрый свой узел (#121).
- `DIVERSIFY_PARALLEL_LEGS` включён в `environment` файла `docker-compose.pi.yml` на сервере. Файла `.env` там нет, и положенный в
  `/data/projects/autobuy` пропадёт при выпуске: запись от 00:50 ниже в этом неверна. `DIVERSIFY_SWEEP` пока выключен.
- CI: 7 частей сервера и 8 частей e2e; зелёный PR оставляет метку `passed-<tree>`, и main с теми же файлами заново не проверяется.
- Медленные тесты сервера разделены, ожидания в них идут на условных часах; сами проверки не менялись.

**Что дальше**
- Живая проверка параллельных покупок после открытия хранилища, затем `DIVERSIFY_SWEEP`.

**Открытые вопросы**
- Нет.

## 2026-12-23 00:55 — `fix/first-send-checks`: подписанное, но не отправленное не уходит с выключенного кошелька (Claude Code)

**Что сделано**
- Первая отправка подписанной транзакции теперь требует включённый кошелёк и получателя из адресной книги, как и сама подпись
  (`neverToBeSent`, `claimUnsent` в `engine/executor.ts`). Раньше проверялись только экстренная остановка и торговля наживо.
- Такая транзакция отбрасывается навсегда (её байты никуда не уходили, номер свободен), а строка возвращается в очередь и заканчивается
  обычными правилами: покупка возвращает деньги в копилку, пересылка и вывод не уходят. Очередь кошелька не стоит.
- Переводы между сетями: с выключенного кошелька ничего не подписывается и не отправляется; подписанное и не отправленное отбрасывается,
  деньги возвращаются в копилку (`dropUnsent` в `engine/bridge.ts`).
- Отправленное хотя бы раз по-прежнему отслеживается и отправляется снова.
## 2026-12-23 00:50 — `fix/parked-queue`: подписанное, но не отправленное идёт первым (Claude Code)

**Что сделано**
- Кошелёк мог застыть навсегда: покупка пакета подписана и не отправлена (стоп, перезапуск), а более старая ждёт деньги, которые та
  держит. Теперь подписанное отправляется первым, без новой подписи (`wallet-work.ts`). Пока его держит стоп, вывод средств проходит.
- Включить `DIVERSIFY_PARALLEL_LEGS` и `DIVERSIFY_SWEEP` без сборки: обе строки в `.env` рядом с `docker-compose.yml` на сервере
  (`/data/projects/autobuy`; файл подключён через `env_file`), затем `docker compose -f docker-compose.yml -f docker-compose.pi.yml up -d --no-build`.
  `docker compose restart` файл не перечитывает. Нет строки — выключено; подходят `true` и `false`.

**Что дальше**
- Независимая проверка и слияние.

**Открытые вопросы**
- Отправка по отозванному API-ключу, подписанная до отзыва, всё ещё уходит: так решено в ADR 0009.
- Получение по CCTP (mint) на выключенный кошелёк по-прежнему подписывается: деньги уже в пути, оно их только доставляет.


- Нет.
## 2026-12-22 23:55 — `fix/lane-pot`: маленькая копилка покупает, а не лежит (Claude Code)

**Что сделано**
- «Авто» тратит копилку на столько токенов, на сколько её хватает сейчас, первыми самые отставшие; остальным записан долг, а купленное
  сверх доли вычитается потом (долг ниже нуля). Число токенов, «все» и лимиты не изменены. Решение владельца: ADR 0016.
- Перевод в другую сеть начинается, только если на месте деньги что-то купят (`shortOnArrival`); иначе ждут с причиной `pot`.
- Копилка, которой не хватает, говорит, сколько, в какой монете и на какой адрес отправить, с учётом раздела депозита (`topUp`).
- Перевод, который не попал в сеть и повторяется сам, читается как «не прошло, пробуем ещё раз» (`BridgeOp.retry`), и следующий
  начинается сразу, а не через тик до 30 с.

**Что дальше**
- Независимая проверка, слияние, выкладка. После неё $2.48 на BNB должны купить 4 токена примерно по $0.62, BTCB останется первым в очереди.

**Открытые вопросы**
- Минимум площадки (Ondo) сообщается без суммы пополнения. Фильтр «Не удалось» в «Активности» всё ещё находит повторённые переводы.
- Перевод, который не попал в сеть, но был подписан, всё ещё считается в дневном лимите переводов.
## 2026-12-22 23:20 — `fix/partial-forward-note`: купленный SOL, который удержал резерв на комиссии

**Что сделано**
- Удержанная часть теперь долг получателю: отдельная строка `forward`, дочерняя к той, что удержала (одна на перевод, пишется вместе с
  её подтверждением). Уходит сама, когда на кошельке есть место сверх резерва и денег копилок, или вместе со следующей пересылкой.
  Если места нет совсем, пересылка ждёт, а не заканчивается. У закрытой стратегии остаток остаётся на кошельке.
- При запуске так же записывается удержанное старой версией (`unrecordedRests`). На проде по запросу только на чтение таких строк одна:
  пересылка c56ad468 покупки e1160447, 3892546 лампортов; у остальных 207 пересылок сумма равна купленной.
- Без адреса доставки: купленный SOL не предлагается как свободный («Use wallet balance»), а комиссии пополняются раньше, чем его съедят.
- Панель (шаг «Доставка»), API и MCP показывают, сколько удержано и что дальше.
## 2026-12-22 23:30 — `fix/open-findings`: открытые вопросы проверки #104

**Что сделано** (на каждую правку тест, который падал до неё; миграции нет)
- Аренды: высота 0 у кошелька, который раньше был у другой стратегии, при запуске заменяется на проверку по времени блока. На сервере
  (кошелёк hd_index 2, только чтение) повторно зачислить нечего: все депозиты записаны до создания DCA Engine или уже зачислены ей.
- Запрос по passkey кончается вместе с закрытием хранилища.
- Старую покупку без перевода движок сам больше не отправляет никогда: она стоит в «Операциях». На сервере таких нет.
- Остановка после включения стратегии: пропущенное зачисляется при следующем запуске (`switch-on.pick-ups` в settings).
- Solana: транзакция, которую не отдаёт ни один узел, держит баланс не дольше `maxDepositAgeSec`; узел старше чтения баланса не спрашивается.
- Превышение 100% не растёт от правки корзины; бумажный вывод ничего не резервирует; CLI обновляет базу только под блокировкой;
  сообщение о закрытом хранилище повторяется, если не ушло.

**Не подтвердилось**
- Права `telegram.key`: при каждом чтении и записи ставится 0600, тест уже был. Запросы Solana: два на монету депозитов, от числа токенов
  на кошельке не зависят.

**Что дальше**
- Независимая проверка, слияние, выкладка.

**Открытые вопросы**
- Вывод через панель вычитается из купленного SOL. Вывод мимо панели движку не виден: «Use wallet balance» тогда предлагает меньше.
- Копилка в SOL платит комиссии сама, без пополнения: её покупки могут немного задеть купленный SOL на том же кошельке.
- Если поднять `maxDepositAgeSec` после того, как баланс с ненайденной транзакцией Solana использован, а узел потом её отдаст, депозит
  зачислится второй раз.
- Если узел сети не отвечает при запуске, пропущенные депозиты не зачисляются, а попадают в «Операции» (как и при включении).

## 2026-12-22 22:58 — `fix/sol-buy`: покупка SOL в корзине Solana

**Что сделано**
- SOL в корзине записан как wSOL, а своп Jupiter закрывает счёт wSOL и платит обычный SOL. Проверка искала wSOL, видела 0 и не
  подписывала. Теперь такая покупка измеряется и пересылается как SOL (`receivedAsset`); минимум и проскальзывание не изменены.
- Вторая половина депозита на BNB ($2.48) ждёт не из-за ошибки: доля каждого из 5 токенов ($0.50) меньше наименьшей покупки
  ($0.61 при лимите комиссии 1%). Купит, когда в копилке BNB будет около $3.04.

**Что дальше**
- Слить после независимой проверки. #109 уже влит сюда из main.

**Открытые вопросы**
- Пересылка SOL не трогает резерв на комиссии (0.01 SOL): если кошелёк ниже резерва, часть купленного SOL останется на нём.

## 2026-12-22 22:20 — `fix/money-edges-review`: замечания повторной проверки #104 (Claude Code, claude2)

**Что сделано**
- #104 и #108 на сервере (28ada06, выкладку запустил владелец; скрипт ответил `healthy`). Обе новые настройки по умолчанию выключены.
- Исправлено пять замечаний, на каждое тест, который падал до правки: адрес, убранный из книги во время симуляции; закрытие хранилища
  во время открытия; бумажный вывод; непрочитанная транзакция Solana при включении стратегии; аренда кошелька, который раньше был у другой.
- Третья проверка (по 2a7a8f70) закрыта здесь же: `getScannedBalance` для Solana (кнопка «Use wallet balance» и включение стратегии),
  отозванный ключ перед подписью, выключенный кошелёк, создание и восстановление хранилища. Раундов Codex в этой сессии больше нет.

**Что дальше**
- Проверка GitHub, независимая проверка, слияние, выкладка. Потом тест владельца на $5.
- До открытия хранилища посмотреть, не создал ли запуск 28ada06 переводы для старых покупок (`executor.recover` в журнале).

**Открытые вопросы** (не исправлено, из той же проверки)
- Первое заполнение аренд (v28) даёт всем высоту 0, и на сервере оно уже прошло: старый кошелёк двух стратегий может отдать прошлые
  депозиты новой. Запрос входа по passkey, начатый до закрытия хранилища, остаётся действительным.
- Solana, `getScannedBalance`: транзакция, которую не отдаёт ни один узел, закрывает «Use wallet balance» для всего кошелька без срока;
  узел новее сканирования, но отставший от чтения баланса, может скрыть депозит, если такая же сумма ушла мимо движка в те же секунды;
  число запросов на кошелёк со многими токенами не измерено.
- Бумажный вывод, пока он ждёт, всё ещё резервирует свою сумму при включении стратегии (отказ, не двойная трата).
- Старая покупка без перевода отправляется при запуске сама, хотя её токены могли вывести в обход движка (`undelivered.ts`).
- Остановка сразу после включения стратегии: пропущенные депозиты не зачисляются до следующего включения (`switch-on.ts`).
- Правка корзины может увеличить старое превышение 100% (`planner.ts`); копия базы и миграция без общей блокировки (`data-files.ts`);
  сообщение Telegram о закрытом хранилище теряется, если отправка не удалась; права `telegram.key` не проверяются.

## 2026-12-22 21:58 — `feat/parallel-legs` (PR #108): слита с #104, замечания проверки закрыты (Claude Code, claude2)

**Что сделано**
- #104 слит в main (8563581d). Здесь конфликты с ним решены: `executor.ts` (`clampToBalance`), `CHANGELOG.md`.
- Проверка сбоев строгая: у каждой подтверждённой покупки есть пересылка, даже если процесс убит между записями.
- Независимая проверка (по 054f4774) потери или двойной траты не нашла. Лишний запрос цены исправлен в 29dbf7b0; ограничение
  «параллельная покупка — одна транзакция» записано в ADR 0015.

**Что дальше**
- Выпустить #108 с выключенными настройками. #104 меняет `UPGRADING.md`, поэтому сервер ждёт ручного запуска (HOLD).
- Тест владельца: около $5 на DCA Engine (Solana), снять время шагов. Во время теста сервер не обновлять.

**Открытые вопросы**
- Настройки включать только после проверки безопасности итогового кода. Повторная проверка #104 идёт уже после слияния.

## 2026-12-22 21:02 — `feat/parallel-legs`: параллельные покупки и общая пересылка в Solana
## 2026-12-22 21:20 — `fix/money-edges` (PR #104): слияние с #103
## 2026-12-22 20:35 — `feat/wallet-pool` (PR #106): исправления после независимой проверки

**Что сделано** (ADR 0015, обе настройки выключены, миграции нет)
- `DIVERSIFY_PARALLEL_LEGS`: до 4 покупок одного пакета за токен сразу. Каждая до котировки резервирует вход, комиссию и аренду
  (`engine/wallet-work.ts`, `claims` в `executor.ts`). Покупки за SOL, пополнения, выводы, конвертации и переводы идут по одному.
- `DIVERSIFY_SWEEP`: до 6 купленных токенов уходят одной транзакцией. Она записана во все строки одной записью в базу и закрывает их вместе.
- На симуляторе часов, от депозита до доставки: 4 покупки 20 с → 7 с; 15 без ключа Jupiter 75 с → 38 с, с бесплатным ключом 17 с.
  Таблица и лимиты — `docs/design/buy-speed.md`.
- Проверка: случайные сценарии со сбоями и остановка процесса на каждой записи пакета (`test/parallel-chaos.test.ts`).

**Что дальше**
- Слияние сразу после PR #106, до #104. С #104 пробное слияние прошло: конфликты в `executor.ts` (`clampToBalance`), `monitor.ts`,
  `bridge-lane.test.ts`, `CHANGELOG.md`. После него в `parallel-chaos.test.ts` проверку пересылки сделать строгой: `if (buy) expect(sent)`.
- Включить без сборки: строка `DIVERSIFY_PARALLEL_LEGS=true` или `DIVERSIFY_SWEEP=true` в `.env` на сервере, затем
  `docker compose up -d --no-build`. По одной: сначала параллельные покупки на одном маленьком пакете, потом общую пересылку.

**Открытые вопросы**
- На живой сети с деньгами не проверялось. Лимит бесплатного ключа Jupiter взят из документации, не измерен.
- Проверка Codex `-Cyber` не прошла: в каталоге аккаунта нет модели Daybreak Blue. Нужна до включения в продакшене.
- Слит main с #105, #107, #103; кошелёк с пропуском сканирования не свободен. Дальше слияние этой ветки, затем #104.
- Telegram: подтверждение «включить», нажатое после закрытия стратегии, ставит `enabled` архивной (депозитов она не получает).

## 2026-12-22 19:45 — `feat/wallet-pool`: пул кошельков (ADR 0014)

**Что сделано**
- Включение стратегии (`engine/switch-on.ts`) берёт из баланса только то, что уже видел скан (`monitor.scannedBalance`). Закрыт последний
  двойной зачёт: деньги увели мимо движка, а новый депозит ещё не прочитан. Где драйвер позиции не хранит (Solana, mock), после чтения
  баланса идёт полный скан сети (`monitor.rescan`). Остаток попадает в «Операции» (`deposits_left`), как в #103.
- Два текста про незасчитанные депозиты сведены в один («could not pick up N … in full»), тест #103 ждёт его.
- `not_delivered` убирается кнопкой «Приховати» (тот же маршрут, что у непрочитанных блоков); такая покупка больше не отправляется.
- Telegram отказывает закрытой стратегии и при показе подтверждения, и при нажатии.
- Кошелёк, который ждёт перевода владельца, имеет свой текст (`scan_waits_own_transfer`): пометить потерянным такой перевод нельзя.

**Что дальше**
- #106 уже влит (аренда кошелька учтена при включении: чужой по аренде депозит не считается пропущенным). Осталось `feat/parallel-legs`,
  затем полный прогон с e2e. Миграции здесь нет, 28-я у #106.
- В панели нет кнопки «продолжить» для остановленного ручного перевода, только API (`POST /api/crosschain/bridges/:id/resume`).

## 2026-12-22 20:25 — `fix/money-edges` (PR #104): исправления после независимой проверки

**Что сделано** (сначала тест)
- `recover()` сам создаёт потерянный перевод, только если по записям купленные токены никто не трогал и получатель всё ещё у стратегии
  (`engine/undelivered.ts`). Иначе покупка стоит в «Операциях» (`not_delivered`). Такая строка сама не исчезает: на проде их нет.
- Включение стратегии одно для панели, правки и Telegram (`engine/switch-on.ts`): переключатель срабатывает сразу, пропущенные депозиты
  засчитываются в очереди кошелька, если стратегия ещё включена. Депозит, чью монету с тех пор тратили вручную или взяла другая
  стратегия, не засчитывается: баланс уже может держать новый, ещё не прочитанный депозит. Читаются только монеты этих депозитов.
- Правка корзины не может вывести стратегии за 100%. Закрытую стратегию Telegram не включает.
- Telegram: повторная настройка не возвращает использованный код и не сохраняется после блокировки или смены пароля; токен, ещё лежащий
  в хранилище, перешифровывается вместе с ним; сообщение о блокировке дожидается сети.
- Старые копии базы удаляются после COMMIT, свой `.partial` — при следующем запуске.

**Что дальше**
- PR #103 сливается первым. `wallet-claims.ts` и `residuals.ts` здесь — его версии слово в слово. При слиянии: тело PATCH взять отсюда, а
  в `pickUpMissed` вычесть из баланса ещё не прочитанное (`monitor.scannedBalance`) и записать `left` через `addScanGap`, как там. До
  этого остаётся один случай: деньги увели с кошелька мимо движка, и новый депозит ещё не прочитан.

## 2026-12-22 19:36 — `fix/money-edges`: ошибки на краях денежного движка

**Что сделано** (коммит на находку, сначала тест)
- Перевод купленного получателю пишется в той же транзакции, что и подтверждение; `recover()` создаёт недостающий.
- Включённые стратегии одного кошелька не берут вместе больше 100% одной монеты: отказ при сохранении и включении. Уже сохранённые
  работают как работали, список стратегий показывает конфликт.
- Депозит старше суток не вкладывается, но владелец узнаёт (событие, Telegram, панель). Ждущий перевода между сетями не устаревает.
- Включение стратегии засчитывает пропущенные депозиты в очереди кошелька и только на ещё свободные деньги.
- Перевод между сетями без монеты на комиссию или с нехваткой баланса не начинается: называет причину, паузы растут.
- Пополнение комиссий идёт и ниже четверти резерва, если монеты хватает на его собственный обмен.
- База новее кода: отказ запуска. Перед обновлением схемы копия `diversify.sqlite.before-v…` (хранятся три), обновление — одна транзакция.
- Разблокировка во время смены пароля не возвращает старый ключ.
- Ссылка привязки Telegram требует главный пароль; привязанный чат узнаёт о ней и об отвязке.
- Деньги за заблокированным хранилищем через 15 минут видны в «Операциях».
- Токен бота вне хранилища (`telegram.key` рядом с базой), переезжает при следующей разблокировке; после запуска с заблокированным
  хранилищем одно сообщение и одно напоминание. Миграций нет: номер 28 свободен.

**Что дальше**
- PR #103 правит те же места (`planner.ts`, `routes-strategies.ts`, `monitor.ts`, `stuck.ts`): кто сливается вторым, сводит вручную.
- Конфликты с `fix/money-edges`: `db/db.ts` (оставить её `migrate` и вызов
  `syncLeases` после него), `engine/planner.ts`, `i18n/server-text/refusals.ts`.

**Открытые вопросы**
- Общий кошелёк, стратегия которого позже получает вторую сеть: поведение прежнее.

## 2026-12-22 20:05 — `fix/evm-scan-catch-up` (PR #103): последние пункты второй проверки

**Что сделано** (сначала тесты)
- `logs.ts`: сбой или отставание одного полного узла — спрашиваем следующий полный; короткий диапазон полного узла важнее ответа по списку.
- `scan.ts`: нет снимка состояния — скан идёт дальше, как на main; движущаяся граница истории больше не останавливает его.
- Пробел без сумм сверяется с балансом позже, когда скан догнал и сделки кошелька закончились (`uncomparedGap` в `monitor.ts`).
- Пополнение токеном с баланса: вычитается то, что пришло по логам после позиции сканера; старое состояние узлов не нужно.
- Отказ в пополнении не дёргает кошелёк, скан которого и так падает. В «Облік» видны номера блоков.
- Нестабильный `incident-tech-future-20.test.ts:247` считает паузу от самого сбоя.

- «block range extends beyond current head block» от publicnode — узел отстал на блок, а не ограничение диапазона: повтор через 0,5 с.
  Урезанный диапазон через час пробуется снова целиком.
- Перевод остановился, а блоки потеряны: сработает только «Позначити втраченим», тексты теперь говорят это.

- Слито с main (#105) и `feat/event-driven-buying` (#107). На стыке: пробуждение не сокращает паузу кошелька, который не читается или ждёт
  перевод (`kick` в `monitor.ts`); планировщик будится сразу после записи депозита, до уведомления о пробеле; узлы Solana, отставшие от
  увиденного блока, не роняют сеть (`getSafeHeight`).

**Что дальше**
- Слияние PR #103, затем #104 (стыкуется по коду включения стратегии).

## 2026-12-22 17:10 — `fix/evm-scan-catch-up` (PR #103): исправления после независимой проверки

**Что сделано** (сначала тесты)
- Пополнение с баланса и разовый запуск: не больше, чем было на позиции сканера; отказ `deposits_unread`, если первого скана ещё не было
  или с кошелька после него уходила транзакция. Отказ сразу запускает скан.
- `scan.ts`: курсор не обгоняет логи токенов; граница истории читается без пропуска доступных блоков; не больше 50 диапазонов за проход.
- `logs.ts`: 5xx/429 и неясные ответы — это сбой, а не «истории нет»; узел с полным ответом важнее узла, который отвечает по списку.
- `/api/ready` и `exitWhenIdleSec` ждут все кошельки.
- Включение стратегии не зачисляет депозиты, замеченные до ручного использования баланса (`creditMissedDeposits`).

**Открытые вопросы**
- Какие API-ключи могут тратить деньги пробела: права не менялись, решает владелец.
- Монета (BNB/ETH) при подтверждениях больше ~128 блоков и узлах без старого состояния: «Использовать баланс» для неё отвечает
  `deposits_unread` (токены работают). Логов у монеты нет, а угадывать нельзя.
- Перезапуск только упавшей части CI не помогает: coverage берёт отчёт первой попытки, нужен новый запуск.

**Дополнение 19:10** (остальные пункты первой проверки и вторая)
- Чтение выплаты Relay по квитанции убрано. Новое правило: пока кошелёк — сторона незавершённого перевода (`openMoveOn`), скан не
  пропускает потерянные блоки и стоит на месте; в «Облік» видны кошелёк и что делать (`scan_waits_transfer`).
- Включение стратегии зачисляет депозиты в очереди кошелька (`walletTurn`); перед зачислением занятые деньги сверяются ещё раз.
- 5xx/429 с JSON-RPC телом — сбой. Непрочитанный токен не блокирует остальные (`unread`). Трата списывается с одной записи, со старой.
- Отставшие узлы: высота берётся максимальная из всех, баланс на ней должен совпасть с использованным.
- Пробел хранится и скрывается по монетам. Остаток после ручного использования баланса виден в «Облік» (`deposits_left`).

## 2026-12-22 16:20 — `fix/evm-scan-catch-up`: сканер депозитов EVM догоняет после простоя

**Что сделано** (сначала тесты: `test/evm/scan-catch-up.test.ts`)
- Причина: publicnode хранит логи BSC около 10 000 блоков (75 минут) и на старые отвечает 403 «Archive requests…», а dataseed не отдаёт
  логи вообще. Fallback заканчивался на dataseed, и показывалась его ошибка.
- `chains/evm/logs.ts`: каждый узел спрашивается отдельно. `scan.ts`: если логов нет ни у кого, читается то, что ещё осталось, а остаток
  кошелька сверяется с учётом. Сошлось — идём дальше молча; нет — пробел пишется вместе с курсором (`engine/scan-gaps.ts`, ключ
  `scan-gaps`, без миграции) и виден в окне «Облік», пока деньги не взяты через «Использовать баланс» или запись не скрыта.
- `getScannedBalance`: пополнение с баланса не берёт деньги, которые пришли после позиции сканера (иначе двойное зачисление).
- Один сбойный кошелёк больше не роняет сеть; предупреждение одно на состояние.

**Что дальше**
- Проверка и слияние PR. Простой дольше ~75 минут на BSC с публичными узлами оставляет пробел; свой RPC с архивом логов это снимает.
## 2026-12-22 19:58 — `feat/event-driven-buying`: покупки без ожидания таймеров

**Что сделано** (правила денег не менялись: подпись, запись, отправка; один шаг подписи на кошелёк)
- Депозит будит планировщик и переводы между сетями, пакет — исполнителя, отправленная транзакция — следующую проверку. 8 покупок
  и 8 пересылок на симуляторе: больше 45 с → 3 с. Таймеры остались страховкой (`engine/loop.ts`).
- Relay: приход ищем каждые 2 с первую минуту; перевод с заполнением через 2 с: 50 с → 14 с.
- Jupiter: темп по его заголовкам, по группам запросов (`jupiter-pace.ts`). Без ключа сборок обмена всего 5 на 10 с, котировок 100.
- Solana: один дешёвый запрос раз в 2 с запускает обычное сканирование (`deposit-watch.ts`): депозит виден через 2 с вместо 20 с.
  Отставший узел больше не может спрятать депозит (`minContextSlot`).
- Зависший или упавший шаг не останавливает остальные кошельки; возраст последнего круга каждого цикла — в
  `GET /api/diagnostics/books`, поле `loops`.

**Что дальше**
- Проверка безопасности, слияние PR. С PR #103 пересекается `engine/monitor.ts` (`loop`, `kick`, вызов `scanWallet`).

**Открытые вопросы**
- Лимиты Jupiter с ключом не измерены (читаются из ответов). На живой сети с деньгами не проверялось.
## 2026-12-22 20:35 — `feat/wallet-pool` (PR #106): исправления после независимой проверки

**Что сделано** (сначала тесты)
- Правка стратегии, пополнение из кошелька, закрытие и правка корзины перечитывают запись после ожидания сети: закрытая за это время
  стратегия больше не оживает и не получает аренду, деньги в неё не кладутся.
- Кошелёк, на который ещё идёт вывод, пересылка или перевод между сетями, не свободен.
- Из нескольких свободных первым берётся тот, где не осталось денег (токен от $1), затем наименьший номер.
- Миграция теперь v28, пустая строка убрана.

**Что дальше**
- Дождаться слияния #103 и добавить пропуски сканирования в `isBusy`.
- Telegram: подтверждение «включить», нажатое после закрытия стратегии, ставит `enabled` архивной (депозитов она не получает).

## 2026-12-22 19:45 — `feat/wallet-pool`: пул кошельков (ADR 0014)

**Что сделано**
- Стратегия арендует кошелёк из фразы, закрытая возвращает, новая берёт свободный с наименьшим номером; новый выводится, только
  когда свободных нет. Всё в одной транзакции (`db/lease-store.ts`, `engine/wallet-pool.ts`).
- Депозит засчитывается стратегии только с начала её аренды; пришедший на свободный кошелёк записан, не инвестируется, предупреждение одно.
- Миграция v28 (`wallet_leases`, `hd_indexes`); следующая ветка (`feat/parallel-legs`) берёт v29.
- Панель, MCP и Telegram: адрес назначается сам, «свободен / общий / раньше был у…».

**Что дальше**
- После слияния PR #103 добавить в `isBusy` проверку пропусков сканирования (`scan-gaps.ts`): кошелёк с пропуском не свободен.
- Порядок слияния: #105, #107, #103, #104, затем эта ветка. Конфликты с `fix/money-edges`: `db/db.ts` (оставить её `migrate` и вызов
  `syncLeases` после него), `engine/planner.ts`, `i18n/server-text/refusals.ts`.

**Открытые вопросы**
- Общий кошелёк, стратегия которого позже получает вторую сеть: поведение прежнее.
## 2026-12-22 19:44 — `fix/asset-reliability`: поиск, выбор и рекомендация активов работают и при упавшем источнике

**Что сделано** (по коммиту на находку, сначала тест)
- Символ монеты и акции не путаются: решает `kind`, иначе 409 `ambiguous` с кандидатами (API и MCP).
- Урезанный список — неудачное чтение, остаётся прежняя копия; повтор через 5 мин … 6 ч, рестарт и «Синхронизировать» не ждут.
- Ночной перемер акции не стирает дневной профиль и лимит на покупку; причина видна: «измерено при закрытом рынке».
- Возраст каждого списка в `GET /api/diagnostics/providers`, на странице токенов и в поиске; одно предупреждение на состояние.
  Токен, которого дважды нет в полном списке, помечен «нет в списке эмитента»; покупки не меняются.
- «Измеряется» всегда с причиной и временем; ошибка запроса — с «Попробовать снова»; пометки неподходящих токенов при добавлении.
- Размер покупки везде один: доля строки в сумме стратегии, без стратегии — $5. Комиссия считается как в executor.
- Ежечасная самопроверка (LINK, NVDA, SPY, PAXG): `engine/self-check.ts`.

**Что дальше**
- Слияние PR. Проверка Codex `-Cyber` не прошла: в каталоге аккаунта нет модели Daybreak Blue; повторить, когда появится.

**Открытые вопросы владельцу**
- Рекомендовать ли акции, измеренные при закрытом рынке?
- Останавливать ли покупку, если токен пропал из списка эмитента или данные об остановке торгов старые? Как подтверждать новый адрес?
- Запрещать ли корзины с непроверенным адресом (сейчас только предупреждение)?

## 2026-12-22 23:00 — `feat/asset-catalog` (PR #102): исправления после проверки безопасности

**Что сделано** (сначала тесты; правки в `tokens/catalog.ts`, `providers/xstocks.ts`)
- Запись xStocks без тикера, ISIN или отметки об остановке не меняет известную акцию, не снимает остановку, новый токен ждёт; список
  считается неполным и перечитывается через 6 ч. То же, если не прочитаны decimals нового токена.
- Токен с рангом CoinGecko становится акцией, только если id CoinGecko называет этого эмитента; монета (CAKE) — никогда.
- Новый символ на акцию, токен которой у эмитента в этой сети уже есть, ждёт второго источника.
- Прогон снятых списков: 6279 токенов, ничего не изменилось.

**Что дальше**
- Слияние PR #102 и деплой. AGENTS.md ждёт ответа владельца.

## 2026-12-22 21:30 — `feat/asset-catalog`: слит main (ac7083c7, выпуск 1)

**Что сделано**
- Исправления выпуска 1 слиты; venue holds и `ordinaryRouteFills` сверены. Если обратный путь у order venue не измерен, цена пула
  теперь «неизвестна», а не нулевая.
- `replan.ts`: удержание, записанное промежуточной сборкой без весов, больше не роняет правку корзины.
- Металлы и темы в поиске актива названы по-украински (`i18n/underlyings.ts`), поиск понимает оба языка; имена фондов — как у эмитента.

**Что дальше**
- Независимая проверка этого коммита, затем PR. AGENTS.md ждёт ответа владельца.

## 2026-12-22 19:00 — `feat/asset-catalog`: выпуск 2 собран поверх `release/lanes-direct`

**Что сделано**
- Слиты `release/lanes-direct` и `feat/asset-finder`; поиск актива с темами работает на новой странице корзин.
- Тексты каталога, списков эмитентов и отказов (`lookalike`, `other_share`) есть по-украински и по-английски (`i18n/server-text`).
- Правило ADR 0013: пул, который order venue лишь обошёл по цене, по-прежнему считается другим путём купить (`ordinaryRouteFills`).

**Что дальше**
- Проверка безопасности и PR после выпуска 1. Правила ADR 0012/0013 в AGENTS.md вносит владелец.

**Открытые вопросы**
- Названия фондов и металлов в поиске («Gold», «Silver») приходят с сервера по-английски.

## 2026-12-22 12:00 — `feat/asset-catalog`: исправления по независимому ревью каталога

**Что сделано** (сначала тесты)
- Подделки отклоняются везде через `basketHold`/`assertNotLookalike`: корзина (и уже сохранённая), новая стратегия, ручная покупка, конвертация.
- Альтернатива акции — только та же акция; сохранённую чужую движок не покупает и предупреждает (`buyableAs`, `wrongTokens`; правка в `scheduler.ts`).
- Списки эмитентов: не меняют класс и эмитента, второй адрес ждёт второго источника, массовая остановка и урезанный v2 не принимаются,
  повтор через 6 ч только для упавшего источника.
- 40% дневного бюджета замеров оставлено корзинам и покупкам; страницы каталога хранятся 30 с и не держат поток.

**Что дальше**
- Полный прогон тестов и проверка безопасности перед PR. ADR 0012 принят; правила 3, 6, 7 и 10 ещё не внесены в AGENTS.md.

**Открытые вопросы**
- Подделку, уже лежащую в корзине как основной токен, движок пока покупает как раньше (с предупреждением); у владельца таких нет.

## 2026-12-22 10:10 — `feat/asset-catalog`: каталог активов по видам и темам (сервер), ADR 0012

**Что сделано** (от `github/main` cbd740bd, миграций нет)
- Акции различаются по ISIN, иностранные листинги придержаны (`listingHold`), токены «только выкуп» считаются остановленными, decimals — с сети.
- Фонды — из каталога Nasdaq Trader (раз в сутки, снимок в коде), темы и «что внутри»: металл, фьючерсы, добытчики.
- XAUm (Matrixdock) закреплён на трёх сетях; 72 подделки отклоняются по адресу.
- `GET /api/assets/catalog`, MCP `browse_assets`; Ondo на Solana измеряется через order venue от $1, причина `below_minimum`.

**Что дальше**
- Панель раздела (`feat/lanes-ux`), удержание долей меньше $1 в движке (читает `minBuyOf`), проверка безопасности перед PR.

**Открытые вопросы**
- Владелец решает: ADR 0012 (правила 3 и 7 потом внести в список AGENTS.md), WTIC, STT, USDM1 и закрытые фонды.
- Корзина с токеном «только выкуп» перестанет его покупать; корзины с Ondo на Solana теперь могут получать меньшие доли по ADR 0004.
## 2026-12-22 12:49 — `feat/lanes-direct`: 7 замечаний последней проверки, мост и переводы (Claude)

**Что сделано** (сначала тесты, миграций нет)
- Каждый переход перевода сверяет всю строку, а не только состояние. FAILED с возвратом денег невозможен, пока депозит подписан,
  отправлен или подтверждён.
- Revert пишется вместе с концом перевода, повторной подписи нет. Просроченный approve не отправляется.
- Приход от Relay засчитывается, только если сеть показывает отправителя Relay, время после депозита и сумму. Иначе решает владелец.
- Котировка без approve не платит за него в расчёте; сводка вкладов считается без рекурсии.

**Что дальше**
- Полный прогон на `release/lanes-direct` после слияния.

**Открытые вопросы**
- EVM-транзакция с комиссией ниже рынка держит кошелёк, пока цена не упадёт. Через 30 минут это видно, с инструкцией. Разрешить ли движку
  самому слать замену с тем же nonce, решает владелец: это вторая подпись (правило денег 1).
- Новый адрес солвера Relay остановит переводы до добавления в `RELAY_PAYERS`.
## 2026-12-22 13:10 — `feat/buy-speed`: замечания независимой проверки к деньгам, отложенным под токен

**Что сделано**
- Ротация больше не купит токен, который убрали из другой корзины, пока считался план: план сверяется со всеми корзинами.
- Лимит токенов за покупку считает и отложенные деньги; остальные токены идут следующими партиями.
- Отложенное не освобождается при правке чужих весов в корзине на нескольких сетях и пока собранная покупка не подписана.
- Случайный тест: ротация, правки, удалённые токены, лимиты. Оба первых дефекта он ловит.

**Открытый вопрос владельцу**
- Дневной лимит считает покупки, но не аренду счетов Solana: при лимите $10 выйдет до $10.20 (по $0.20 за новый счёт). Так говорит
  и текст панели, поэтому поведение не менялось, поправлена документация. Если аренда должна входить в лимит, это отдельное решение.

## 2026-12-22 12:25 — `release/lanes-direct`: собран выпуск 1 (архитектор, Claude)

**Что сделано**
- Влиты feat/lanes-direct, lanes-ux, buy-speed, market-data-3, error-i18n, activity-notify, baskets-page и дублирование.
- Полный прогон зелёный: сервер 3915, панель 1273, MCP 257, e2e 326.
- Обновление базы 26 → 27 проверено на копии данных прода без ключей: стратегии, корзины, вклады, покупки и настройки те же.
- `driver-failures` иногда падал: чтение комиссии в ту же миллисекунду брало прошлое значение. Исправлено.

**Что дальше**
- Независимая проверка, PR, выкладка. `.env.example` изменён, поэтому скрипту выкладки нужен `FORCE=1`. После перезапуска хранилище нужно открыть.
- Выпуск 2: `feat/asset-catalog` и `feat/asset-finder`. Перевести новые ошибки `lookalike` и `other_share`.
- После выкладки посмотреть, ушли ли предупреждения Solana RPC о лимите.

## 2026-12-22 11:30 — `feat/error-i18n`: все ошибки на языке панели

**Что сделано**
- Панель переводит тексты сервера по таблице `apps/web/src/lib/i18n/server-text/` (читает и старые записи из базы). Сообщения,
  коды и статусы API не изменились; добавлено необязательное поле `about` (стратегии, сеть без адреса).
- Корзина, отклонённая из-за стратегии, называет её и ведёт к нужному адресу. Адрес для ещё не используемой сети теперь можно
  сохранить в стратегии заранее: раньше поле не показывалось, и выйти из ошибки было нельзя.
- Новая ошибка без перевода роняет тесты (`server-text.test.ts`, `ui-text.test.ts`). Как добавить: `docs/design/error-display.md`.

**Что дальше**
- Ветки с новыми ошибками при слиянии добавляют по строке в таблицу: тест назовёт каждую.

**Открытые вопросы**
- Сообщения самих сетей и бирж без DVF-кода остаются на английском, после слов «Повідомлення сервера».
## 2026-12-22 — `feat/buy-speed`: исправления после денежного ревью, влита `feat/lanes-direct` (b27c9457)

**Что сделано** (сначала тесты, миграций нет)
- Ожидание минимума считается для пары «токен и монета»: мелкая часть в одной монете больше не держит весь банк. Случайный тест проверяет,
  что простаивает не больше суммы минимумов.
- Отложенное сохраняется при ротации корзин и при правке чужих весов. Отказ учитывается по его размеру и лимиту, премия к цене акции не
  в счёт. Если дневной лимит оставил меньше $1,05, покупка ждёт следующего дня UTC.
- Solana RPC: 731 → 540 запросов на раунд из 16. Сканы вкладов в простое упирались в лимит: 25 запросов в секунду. Теперь 8.

**Что дальше**
- Слить с `feat/asset-catalog` и `feat/lanes-ux`; после выкладки посмотреть, ушли ли предупреждения о лимите RPC.

**Открытые вопросы**
- ADR 0013 ждёт подтверждения владельца. Тариф Helius на проде не проверен; лимит 10 в секунду взят из их документации.


## 2026-12-22 10:04 — `feat/buy-speed`: быстрее покупки на Solana, минимум $1 у Ondo

**Что сделано** (ветка от a52ec1fc, влиты 9dce2259 и 7a93d064 из `feat/asset-catalog`)
- Запросов к Jupiter на покупку: 4,4 → 2,5 без ключа, 3,5 → 2,4 с ключом; раунд из 16 монет с пересылкой 273 → 192 с и 205 → 167 с (модель,
  `test/solana/buy-speed.test.ts`). Таблица запросов и цифры — `docs/design/buy-speed.md`.
- Ночные «Winning quote has no transaction» шли от измерителя ликвидности: он спрашивал заявку на пустой адрес. Больше не спрашивает.
- Минимум $1 — только у площадки заявок Jupiter, обычный маршрут берёт и $0,35. Доля такого токена копится в банке до $1,05 (ADR 0013).

**Что дальше**
- Слить с `feat/asset-catalog` (d9932b60 меняет `engine/tradability.ts` рядом с этой веткой), проверить на проде медианы `executor.timing`.

**Открытые вопросы**
- ADR 0013 ждёт подтверждения владельца. Настоящих сделок новой версией не было.
- Планировщик между сетями (`engine/lane*`) про минимум не знает: деньги подождут уже на своей сети.
## 2026-12-22 10:13 — Claude Code (Opus 5.6), `feat/lanes-direct`: вклад покупает там, куда пришёл (ADR 0011)

**Что сделано** (сначала тесты, миграций нет, v27 свободна)
- Переключатель «Переводы между сетями» выключен у новых стратегий: вклад целиком остаётся в своей сети. Старые стратегии при
  обновлении не меняются. Правка, которая добавляет стратегии вторую сеть, выключает переводы; ответ говорит об этом в `movesTurnedOff`.
- Лимит комиссии моста считает полную стоимость вместе с сетевой комиссией: свежая цена, приоритетная комиссия Solana, потолок при
  подписи в EVM. Встречные долги сетей сначала гасятся в учёте.
- Сводка по вкладу (`summary`): куплено, покупается, ждёт, нужны вы, не удалось проследить.
- Независимые ревью: подтверждённые находки исправлены. Главное: переключатель проверяется прямо перед подписью, подписанная, но не
  отправленная транзакция снимается; отмена вывода не возвращает погашенный долг.
- Второй круг ревью: отправка и снятие транзакции решаются одной записью в базе (два процесса не разойдутся), на Ethereum перевод не
  начинается без обычного запаса по комиссии, сводка по вкладу не разрастается.

**Что дальше**
- Дизайн экранов идёт в `feat/lanes-ux`. Поля для него: `movesTurnedOff`, `plan.lane.quote.costUsd/costPct`, `summary`.
- Слить обе ветки, обновить прод.

**Открытые вопросы**
- Настоящих переводов этой версии не было: проверено на тестах и записанных котировках.
- Случай с прода: $5 USDT в Solana, корзина 50/50 с BNB; $2.50 ждут $5.80 из-за лимита 0,5%. Текст ожидания теперь называет настройку.
## 2026-12-22 10:00 — `feat/market-data-3`: рыночные данные, часть 2 (#98)

- **Сделано:** список цен хранится на сервере (переезд из браузера один раз, API-ключ только читает); обновление по приоритету
  (`market/service.ts`, раунд 30 с); DefiLlama для токенов без пары на DexScreener; цена акции (xStocks) и капитализация компании
  (SEC EDGAR). Порядок, бюджет запросов и защита цен покупок: `docs/MARKET_DATA.md`.
- **Миграция v27** (таблицы `watchlist`, `market_checks`, `company_shares`): номер сверить при merge с соседними ветками.
- **Решение владельца:** капитализация акций выключена, пока не задан `DIVERSIFY_SEC_CONTACT` (этот текст уходит в SEC).
- **Не проверено:** живой ответ SEC EDGAR (нужен контакт) и нагрузка на Raspberry Pi.

## 2026-12-22 00:40 — Claude Code (Opus 5.6), `feat/protocol-upgrade`: большое обновление движка, учёта, MCP и входа

**Что сделано**
- Собраны вместе PR #95, #97, #99, ветка PR #49, измеритель ликвидности и шесть задач: исполнение (ADR 0008), учёт, сравнение сетей,
  индекс ошибок, MCP `full` (ADR 0009), вход. Миграции v23–v26.
- Три независимых ревью и проверка Codex. Подтверждённые находки исправлены, тесты написаны первыми. Главное: срок и номер сделки
  Solana проверяет наш узел, обычный обмен Jupiter проверяется на точное списание, отзыв ключа останавливает начатое.

**Что дальше**
- Дневной лимит на покупки и пополнения по API-ключам ($500, решение владельца) и доля акции в токене (ADR 0010) входят в этот релиз.
- После обновления прода: разблокировать хранилище, проверить учёт и 0,892 USDT операции dcff7fe1 (её обмен в сеть не попал).

**Открытые вопросы**
- Не проверено: MetaMask/Phantom на телефоне, живой MCP-клиент, настоящие сделки новой версии.
- Новый тип маршрута Jupiter, которого нет в таблице `swap-guard.ts`, будет отклонён, пока его не добавят.

## 2026-12-19 20:10 — Claude Code (Opus 5.5), `feat/liquidity-measurer`: измеритель ликвидности по ADR 0007

**Что сделано** (сначала тесты)
- Очередь `liquidity_due` в SQLite (миграция v23), переживает перезапуск. Приоритеты: P0 — корзина стратегии с раундом в
  ближайшие 2 ч; P1 — корзины включённых стратегий (каждый час; on_demand — только P0); P2 — то, что смотрит владелец
  (≤10 новых за взгляд, ≤10 в очереди, новый взгляд вытесняет старый).
- Бюджет (`engine/liquidity-budget.ts`): Jupiter без ключа 9 запросов/мин и 4000/день, с ключом 18/мин и 12000/день;
  Uniswap+Kyber 20/мин и 5000/день; учёт в KV. Пейсер Jupiter пропускает покупки вперёд фоновых запросов (приоритет 3).
- Лестница останавливается на первом неисполнимом размере; отвеченные размеры сохраняются сразу, повтор — только пропущенных;
  после 3 попыток охлаждение 1 ч → 24 ч, взгляд его не сбрасывает.
- TTL по классу: deep 24 ч, ok 12 ч, тоньше 6 ч; P0 — старше 20 ч. Акции меряются в любое время, профиль с `session`;
  в сессию перемеряются замеренные вне её. Размещение меряет только 2 лучших варианта без нарушений правил.
- Панель: «Measuring… · #3 in queue», в таблице чипа «Measured outside US market hours».
- ADR 0007, правка AGENTS.md (текст под правилами размещения), LIQUIDITY.md, ASSET_PLACEMENT.md, ADR 0003 п.5.

**Что дальше**
- Ревью PR; после merge PR с панелью (#95) этот PR покажет только свой дифф.

**Открытые вопросы**
- Миграция v23: если другой PR тоже добавит миграцию, номер придётся сдвинуть.

## 2026-12-19 19:20 — Claude Code (Opus 5.5), `feat/liquidity-panel`: чип ликвидности не прячет данные за «Measuring…»

**Что сделано** (сначала тесты)
- Чип показывает последний профиль, пока токен меряется заново (точка пульсирует), с возрастом старше 6 ч («· 8h»);
  старше 24 ч — «Outdated · 3d» без оценки. «Measuring…» — только когда данных нет вовсе.
- Без замера — размер пулов с пометкой «not a quote», без оценки (правило 4).
- Советы корзины не пропадают на время повторного замера.
- Опрос раз в 30 с и только чтение (`check:false`); измерить просит лишь первый взгляд на список.
- Мок: `?mock=measuring` (всё в очереди). Скриншоты 1280/360 в `docs/media/liquidity/`. `docs/LIQUIDITY.md`: раздел о чипе.

**Что дальше**
- PR 2: измеритель (очередь в SQLite, бюджет, частичные профили, TTL по классам, акции в любое время) + ADR 0007.
## 2026-12-19 19:40 — Claude Code (Opus 5.5), `ui/error-display`: ошибки простыми словами (#96)

**Что сделано**
- Дизайн: `docs/design/error-display.md` (где ошибки видны сейчас, как у Stripe/Vercel/Uniswap/Sentry, модель из 4 слоёв, семьи и иконки, группировка).
- Каталог (`packages/shared/src/error-codes.ts`): у каждого кода `family` (иконка) и `fixIn` (где чинить); заголовки без жаргона
  (RPC/nonce/provider → «Network node is busy», «Outside service is down» …). `groupErrors` (`error-groups.ts`): одна группа на код,
  счёт, сети, первое/последнее время, до 3 исходных текстов. Тесты на полноту каталога и группировку.
- Панель: `ErrorNotice` (иконка + заголовок; наведение/тап — причина и «повторится сам / нужны вы»; «Details» — что было, что дальше,
  как исправить со ссылкой, где и как часто, исходный текст и код свёрнуты) вместо чипа с кодом везде (детали покупки и перевода,
  шаги пачки, строки активов). `ErrorGroups`: открытая пачка и уведомление «N buys failed» на Главной показывают одну строку на ошибку
  со счётом и сетями. Подсказка здоровья сети — заголовок вместо сырого текста. Справка по кодам: иконка и заголовок первыми.
- Сервер: `ChainStatus.lastErrorCode`. Telegram и MCP: «Заголовок: текст (DVF-…)».
- Мок: `?mock=errors` (одна и та же ошибка на нескольких покупках в Solana и BSC). Скриншоты 1280/360 в `docs/media/error-display/`.
- После ревью Codex (каждое — сначала падающий тест): закончившаяся попытка не обещает «повторится сам» («Stopped»); наведение
  не уводит фокус при закрытии; `redactSecrets` маскирует `"x-api-key"`/`"x-access-token"` в JSON; редактируются `note` перевода,
  `error` пачки в ленте и сообщение ошибки MCP; в Telegram код идёт перед текстом («Title (DVF-…): text»), обрезка его не съедает.
- Проверки: lint, typecheck; сервер 3241, web 997, mcp 232; e2e 262; сборка web.
- После независимого ревью (каждое — сначала падающий тест): у кода своё поле `next` (retries / stopped / needs_you) вместо вывода
  из `retryable` (замок хранилища и газ — needs_you, неизвестная — не обещает повтор, «нет маршрута» — retries); новый DVF-BRG-008
  «Transfer order expired» для истёкшего заказа Relay, DVF-BRG-006 — только отказ заказа/котировки; `no_quote` → DVF-BRG-004 только
  для переводов, у свопа — по тексту, иначе DVF-BUY-003. `redactSecrets`: ключи в одинарных кавычках, пути Alchemy/Infura/QuickNode
  без схемы, `Basic`, слова как у сид-фразы (12+). Фокус возвращается на ошибку после Details из наведения; `aria-label` у подсказки;
  «Stopped» считается по группе; цвет иконки в окне как у строки.

**Что дальше**
- Ревью PR.
## 2026-12-19 19:45 — Claude Code (Opus 5.5), `feat/market-data`: рыночные данные, часть 1 (#98)

**Что сделано**
- CoinGecko: поля `/coins/markets` (цена, капитализация, объём, 24h, `last_updated`) больше не выбрасываются; котировка актива
  пишется всем токенам с тем же `coingecko_id` во всех сетях (`tokens.quote`, миграция v23), раз в 30 мин (`market/service.ts`).
- `marketFigures` (shared): цена/24h/объём/капитализация с источником и временем; объём — DEX этой сети, иначе «все площадки»;
  у акций капитализация только компании (во 2-й части), у ETF — «ETF»; состояния pending/none/testnet. Колонки сортировки = показанное.
- Панель: каталог, диалог токена, watchlist, редактор, top movers — `MarketValue` (возраст при устаревании, «Нет источника»);
  кошелёк: «+ N без цены» у итога. MCP: источник и время у каждой цифры. Мок: пробелы как в реальном каталоге.
- Правки после ревью Codex (стандартное; `-Cyber` недоступен: у аккаунта нет моделей Daybreak Blue): кривое поле CoinGecko
  не лишает монету ранга; смена/снятие `coingecko_id` убирает котировку; акции не берут котировку монеты; изменение 24h — только
  из источника цены (или такого же свежего); FDV не выдаётся за капитализацию; пустой ответ DexScreener помечает «проверено».
- Проверки: lint, typecheck; сервер 3261, web 990, mcp 231; e2e 262 (3 новых).

**Что дальше**
- Часть 2: DexScreener/Jupiter по приоритетам (held > корзины > watchlist > видимая страница > фон), акции (EDGAR), watchlist на сервере.

**Открытые вопросы**
- Нет.

## 2026-12-19 18:30 — Claude Code (Opus 5.5), `feat/lanes-review-minors`: мелкие правки после ревью #91

**Что сделано** (каждое — сначала падающий тест)
- Дневной лимит считает перевод в день одобрения (`COALESCE(approved_at, created_at)`).
- Добавление полосы удаляет одобрения стратегии для другого набора полос (L1→L2→L1 спрашивает снова).
- Сохранённые до появления `autoLanes` настройки кросс-чейна читают его как выключенный; включает только v22.
- Котировка, отклонённая не из-за истечения: предложение закрыто без отправки, деньги снова в долге, 409 `quote_refused`,
  аудит `lanes.proposal_refused`, на следующем круге — новое предложение. ADR 0005 дополнен.
- Проверки: lint, typecheck; сервер 3235, web 990, mcp 231; e2e 259.

**Что дальше**
- Ревью и merge PR.

**Открытые вопросы**
- Нет.

## 2026-12-19 16:20 — Claude Code (Opus 5.5), `feat/lanes-default-on`: слит main (#92, #93)

**Что сделано**
- Конфликты: `store.ts` (импорты: оба набора), `lane-funder.ts` (импорты main + исход `proposed`), `cross-chain-ux.md` (ADR 0005 построено,
  «Не построено» — только принятие флага дрейфа размещения). Гейт одобрения стоит перед `walletTurn`/`shortOfFree` в `stepApproved`.
- `lane-claims`: PLANNED считается занятым только для предложения полосы; план ручного моста ничего не занимает до одобрения
  (иначе падал тест #92 `bridge.test.ts`).
- Проверки: lint, typecheck; сервер 3231, web 990, mcp 231; e2e 259.

**Что дальше**
- Ревью PR #91.

**Открытые вопросы**
- Нет.

## 2026-12-19 15:10 — Claude Code (Opus 5.5), `feat/lanes-default-on`: правки после ревью безопасности PR #91

**Что сделано** (каждое — сначала падающий тест)
- v22 включает переводы, только если сохранённые настройки кросс-чейна равны старым умолчаниям во всех полях, в журнале нет выбора
  владельца и мостов не было вовсе (аудит обрезается общим лимитом строк).
- Мост: каждая новая подпись (и депозит после подтверждённого approve) требует включённого переключателя стратегии и одобрения
  ТЕКУЩИХ хэшей полос и политики (считаются из настроек, не из плана). Повторная отправка подписанного — без проверки.
- Одобрение: устаревшую котировку одобрить нельзя — ничего не записано, предложение FAILED, деньги снова в долге, 409
  `quote_expired`, фандер предлагает заново. Хэши и лимиты читаются ещё раз внутри транзакции записи, после `verifyRelayQuote`.
- У стратегии одно одобрение; смена настроек кросс-чейна удаляет одобрения другой политики (P1→P2→P1 спрашивает снова).
- Предложение без ответа заканчивается через 24 ч (`lanes.proposal_expired`); открытые предложения не считаются в лимитах
  (`laneCapRefusal`), лимиты проверяются при одобрении. ADR 0005, CHAIN_LANES, cross-chain-ux обновлены.

**Что дальше**
- Ревью PR #91 владельцем; Codex `-Cyber`, когда появится модель Daybreak Blue.

**Открытые вопросы**
- Нет.

## 2026-12-19 13:40 — Claude Code (Opus 5.5), `feat/lanes-default-on`: панель и MCP (ADR 0005)

**Что сделано**
- Панель: «Первый перевод между сетями ждёт вас» на Главной и в стратегии; диалог предложения (сумма, откуда/куда, минимум
  на выходе, комиссия и лимит, время котировки, причина), «Одобрить» / «Не сейчас». Переключатель «Moves between chains»
  в настройках стратегии; строка `lane-moves` знает состояние `strategyOff`. Скриншоты 1280/360 в `docs/media/lanes-default-on/`.
- Мок: переводы по умолчанию включены; флаги `?mock=proposal` и `?mock=lanes-off`; маршруты approve/cancel/lane-transfers.
- MCP: `list_lane_transfers`/`get_lane_transfer` показывают `proposal: true`; тест — инструмента одобрения нет, все инструменты полос только читают.

**Что дальше**
- PR #91 открыт (не смёржен). Проверки зелёные; Codex -Cyber не запущен: нет модели Daybreak Blue в каталоге — прогнать, когда появится.

**Открытые вопросы**
- Нет.

## 2026-12-19 12:30 — Claude Code (Opus 5.5), `feat/lanes-default-on`: API одобрения и переключатель стратегии

**Что сделано**
- `POST /api/crosschain/bridges/:id/approve` для переводов полос идёт в `engine/lane-approval.ts` (только сессия владельца):
  повторная проверка переключателей, live, стратегии, хэшей политики и полос (иначе предложение закрыто, 409 `policy_changed`),
  котировки; одна транзакция — строка `lane_approvals` и APPROVED. Просроченная котировка: одобрение записано, предложение FAILED,
  деньги снова в долге, следующий раунд стартует по политике. Аудит `lanes.approved`, `lanes.proposal_expired`.
- `PATCH /api/strategies/:id/lane-transfers` (владелец; ключи — 403), аудит `strategy.lane_transfers` (до/после). Вид стратегии:
  `laneTransfers`, деньги предложения в `owed` с причиной «Waits for your approval…».
- Тесты `lanes/approval-api.test.ts` (10). Все серверные тесты зелёные (incident-tech-future-20 один раз упал под нагрузкой, отдельно проходит).

**Что дальше**
- Панель и MCP.

**Открытые вопросы**
- Нет.

## 2026-12-19 11:40 — Claude Code (Opus 5.5), `feat/lanes-default-on`: гейты фандера и моста (ADR 0005)

**Что сделано**
- Фандер: без одобрения (стратегия, `lanesHash`, `policyHash`) первый живой перевод — предложение (PLANNED, кредиты списаны,
  котировка в плане), аудит `lanes.proposal` и Telegram-пинг; пока оно открыто — стратегия ничего не начинает; после «Не сейчас» 6 ч.
  Переключатель стратегии (`lane_transfers`) блокирует и живые, и бумажные. Бумага больше не трогает долги реальных депозитов.
- Мост: без совпадающего одобрения или при выключенной стратегии неподписанная операция не подписывается; повторная отправка
  подписанной — всегда. `lane-claims` держит деньги предложения, закрытие стратегии отменяет его.
- Тесты `lanes/approval.test.ts` (13); старые тесты переведены на одобренную стратегию / тестовые депозиты.

**Что дальше**
- API: одобрение, переключатель стратегии; вид стратегии; панель; MCP.

**Открытые вопросы**
- Нет.

## 2026-12-19 10:50 — Claude Code (Opus 5.5), `feat/lanes-default-on`: миграция v22 и значения по умолчанию

**Что сделано**
- `DEFAULT_CROSS_CHAIN`: `enabled` и `autoLanes` включены. v22: `strategies.lane_transfers` (1), таблица `lane_approvals`,
  включение переключателей в сохранённых настройках, если в журнале нет `settings.audit` «Cross-chain …». Тесты `lanes/default-on`.
- Найден и исправлен баг: zod v4 `.partial()` сохраняет default, поэтому PATCH `/api/settings/cross-chain` без поля сбрасывал
  `autoLanes` и лимиты к значениям по умолчанию. Тест сначала падал.

**Что дальше**
- Гейты фандера и моста.

**Открытые вопросы**
- Нет.

## 2026-12-19 10:20 — Claude Code (Opus 5.5), `feat/lanes-default-on`: ADR 0005 и правило 2 (пакет A, #63)

**Что сделано**
- Решение владельца 2026-12-19 записано: `docs/adr/0005-lane-transfers-on-by-default.md` (переводы по умолчанию включены, v22,
  переключатель стратегии, одно одобрение на стратегию, бумажный режим не трогает долги реальных депозитов, «Не сейчас» — 6 ч).
- AGENTS.md, правило денег 2; `docs/CHAIN_LANES.md`, `docs/design/cross-chain-ux.md` — решения Q1–Q3.

**Что дальше**
- Миграция v22 и тесты, затем гейты фандера и моста, API, панель, MCP.

**Открытые вопросы**
- Нет.

## 2026-12-19 14:20 — Claude Code (Opus 5.5), `feat/withdraw-guard`: третье ревью PR #92

**Что сделано**
- Вывод монеты сверх свободного: стратегии платят весь резерв комиссии, `feeTake.short = min(reserve, committed)` — неиспользованное
  возвращается им после майнинга.
- Solana: перевод токена, открывший ATA получателя, записывает ренту вместе с комиссией (`fee`) — она не возвращается как неистраченная.
- Закрытие стратегии с отправкой: закрытие и отправки — в `walletTurn`, комиссии должны помещаться в свободную монету до закрытия
  (409 `fee_not_free`, ничего не закрыто). ADR 0006 обновлён.

**Что дальше**
- Merge PR #92 (ревью: Critical нет).

**Открытые вопросы**
- Панель не предлагает пароль заранее для `fee_not_free`; ручная покупка комиссию из свободной монеты не резервирует.

## 2026-12-19 13:10 — Claude Code (Opus 5.5), `feat/withdraw-guard`: второе ревью PR #92

**Что сделано**
- Critical: `fundingSources` (пополнение стратегии, разовый запуск) считает свободное через `walletResiduals` — одна функция для
  всех путей; зависший вывод больше не виден им как свободный. `walletResiduals` считает все открытые реальные кредиты кошелька.
- Мост: последняя проверка перед подписью берёт свободное без обрезки до нуля (`signedFreeOf`).
- Solana: оценка перевода токена включает ренту ATA получателя, если её надо создать.
- Резерв доли комиссии зависшего вывода (`params.feeTake`); после майнинга разница резерва и `feeNative` возвращается стратегиям
  (`withdraw-fee-refund:`); repair `sentVerified` — вывод признан отправленным (кредиты `withdraw-sent:`), `expiredVerified`
  покрывает и «первая транзакция прошла»; `walletTurn` с таймаутом и `AbortSignal` — мост при зависшем RPC отдаёт очередь, ничего
  не одобряет и не подписывает.
- ADR 0006: п. 1, 4, 8, 9.

**Что дальше**
- Ревью PR #92, merge владельцем.

**Открытые вопросы**
- Панель не предлагает пароль заранее для `fee_not_free`; ручная покупка комиссию из свободной монеты не резервирует.

## 2026-12-19 11:40 — Claude Code (Opus 5.5), `feat/withdraw-guard`: замечания security-ревью PR #92

**Что сделано**
- Critical 1: вывод с деньгами стратегий, завершившийся без подтверждения, пока транзакция могла уйти (просрочена / landed без
  confirmed), держит кредиты и всю сумму в резерве (`UNRESOLVED_WITHDRAWAL`, `flyingOn`): не свободно, даже с паролем; стратегия
  не архивируется. Сверка показывает его среди uncertain; repair с `expiredVerified` возвращает кредиты один раз через `settleUnspent`.
- Critical 2: каждый открытый мост (не только lane) — claim на кошельке-источнике с APPROVED до майнинга burn; проверка свободного
  в мосте (approve и перед первой подписью) — в `walletTurn` (вынесен в `lib/wallet-turn.ts`, funding.ts реэкспортирует).
- Important 3/4: комиссия вывода — из свободной монеты (`transferFeeReserve`); токен без свободной монеты на комиссию — 409
  `fee_not_free`, с паролем — монета стратегий за комиссию (`params.committedFee`, возврат тем же settlement; при revert — списана
  `withdraw-fee:`). Вывод монеты, когда свободного меньше комиссии: берётся amount + fee − free. Transfer requests тоже требуют
  комиссии из свободной монеты.
- Minor: `bad_password` — только «Wrong master password» (ошибка vault — в лог); `withdraw.committed` и новый `withdraw.returned`
  пишутся в той же транзакции; контракт-сэмпл «вся свободная монета» вернул.
- Merge github/main. ADR 0006 обновлён (п. 2, 4, 8, раздел Withdrawals).

**Что дальше**
- Ревью PR #92, merge владельцем.

**Открытые вопросы**
- Панель не предлагает пароль заранее для `fee_not_free` (токен, когда вся монета — стратегий): показывается ошибка сервера.
- Ручная покупка (своп) комиссию из свободной монеты пока не резервирует.

## 2026-12-19 08:05 — Claude Code (Opus 5.5), `feat/withdraw-guard`: вывод берёт только свободный остаток (ADR 0006, пакет B)

**Что сделано**
- `POST /api/withdraw`: в очереди кошелька (`walletTurn`) читает свободное (`walletResiduals`); сверх него — 409 `committed_funds`
  (сколько свободно), сверх остатка вне открытых операций — 409 `not_available`. `spendCommitted: { password }`: только сессия
  владельца, мастер-пароль, только live (paper — 409 `paper_mode`), аудит `withdraw.committed`, лимит 30/мин.
- Лишнее берётся из открытых кредитов кошелька (старые первыми, долги линиям тоже) в той же транзакции: `batch_id = withdraw:<id>`,
  сдача с последнего кредита — отдельный кредит. Возврат — `settleUnspent` (settlement.ts), только если ничего не могло уйти;
  повтор такого вывода запрещён (409 `committed_returned`). Вывод нативной монеты с чужими деньгами не урезается «минус комиссия»:
  падает до подписи, деньги возвращаются.
- Другие пути: ручная покупка — только свободное (409), подтверждение transfer-request — в `walletTurn`; convert, закрытие
  стратегии, мосты, MCP — уже соблюдают (см. ADR 0006, раздел «Withdrawals»).
- Сверка: `withdrawn` в `AssetLedger`; часть депозита — статус `withdrawn`.
- Панель: «Free X of Y», пресеты и «Все» — до свободного; больше — отдельное подтверждение на Review: кнопка «Взять с мастер-паролем» + пароль.
- По ревью (Codex, стандартный режим — Cyber недоступен): повтор вывода/ручной покупки снова проверяет свободное; комиссия нативного
  вывода — из свободного; токен, неизвестный движку, читается; in-flight читается до и после балансов; вывод с чужими деньгами
  не исполняется как paper; закрывающаяся стратегия не архивируется, пока такой вывод открыт; CASH-кредит показывается `withdrawn`.
- AGENTS.md: денежное правило 5. Тесты: `test/withdraw-guard.test.ts` (14), e2e `withdraw.spec.ts`.

**Что дальше**
- Ревью PR, merge владельцем.

**Открытые вопросы**
- Вывод, чья транзакция признана просроченной, держит кредиты взятыми до проверки владельцем (repair сверки — только для покупок).
## 2026-12-19 00:47 — Claude Code (Opus 5.5), `docs/wallets-and-evm-fees`: дизайн мелких покупок на Ethereum (#26) и модели кошельков (#12)

**Что сделано**
- `docs/design/evm-small-buys.md`: цифры (комиссия и минимальная покупка при 0,05–8 gwei, ноги корзины #26 по депозитам — посчитано
  функциями `feeFloor`/`splitBatch`/`owedAfter` из main), текущий поток после #30/#32, что ещё не так (нет запаса на пике газа,
  апрув считается в каждой ноге, газ модели вместо газа маршрута, перекупка не запоминается, нет ожидания дешёвого газа), варианты A–E,
  инварианты, риски, рекомендация (A+B сейчас), тест-план.
- `docs/design/wallet-model.md`: модель сейчас (индекс 0, полосы, общие кошельки), найденное (кошельки полос — в «Не привязанных» с Sweep;
  общий кошелёк + полосы блокируют правку второй стратегии; Attach не вкладывает имеющийся баланс), варианты A–D, миграция без
  движения денег с необратимыми шагами, рекомендация B (шаги 1–3).
- Вопросы владельцу — в `docs/tasks/QUESTIONS.md` основной папки (2026-12-19, #26 и #12). Кода нет.

**Что дальше**
- После одобрения: #12 шаг 1 (группировка кошельков полос, решения не требует) — первым; #26 вариант A тремя срезами с падающими тестами.

**Открытые вопросы**
- `maxFeePct` по умолчанию для Ethereum, максимум ожидания газа, Permit2/одна транзакция, один владелец на кошелёк, запрет Sweep горшка.

## 2026-12-19 — Claude Code (Opus 5.5), `feat/token-search-ranking`: правки по ревью PR #93

**Что сделано**
- Влит свежий `github/main`.
- Скорость: дешёвый фильтр совпадения до тиров, тиры считаются один раз (MATERIALIZED), порядок — по узким строкам, счётчик из
  той же выборки. Тест на синтетическом каталоге 50k (`search-perf.test.ts`): каждый поиск не дольше 4× простого LIKE.
- Placement: снова порядок по ликвидности (выбор движка не меняется, тест); крипто-токен только из курируемого списка не считается
  verified (правило 1, тест); Find an asset предлагает только такие (эмитент/закреплён/CoinGecko).
- Тиры: монета сети снова отдельный верхний тир; точное имя компании = точный символ, решает доверие (мем «APPLE» ниже AAPLx).
- UI пикера: сортировка акций как была (Liquidity). `stockTickersFor` удалён.

**Что дальше**
- Ревью и merge владельцем.

## 2026-12-19 — Claude Code (Opus 5.5), `feat/token-search-ranking`: поиск токенов ранжируется как на биржах

**Что сделано**
- `docs/design/token-search.md`: было/стало, правила с источниками, решения.
- Один порядок поиска: тир совпадения (точный символ/тикер/адрес/монета сети > точное имя/компания > префикс символа > префикс
  имени > начало слова > подстрока от 3 символов) → тир доверия (эмитент/закреплён/CoinGecko > список > непроверенный; непроверенные
  в поиске скрыты, кроме точного адреса; каталог показывает их последними) → уже в корзине (`held`) → ранг (у акций — капитализация
  компании, companiesmarketcap.com, 2026-12-19) → ликвидность → символ. Один актив (CoinGecko id; тикер акции по всем эмитентам и
  сетям) идёт подряд. SQL сервера и `packages/shared/src/token-rank.ts` (мок, Recent) сверяет одна таблица
  `apps/server/test/tokens/search-ranking.test.ts`.
- Баги: флаг "false" в запросе читался как true; тестнеты отсекаются на сервере (`mainnet`); representations: правило 7+ символов
  и расхождение мока; порядок запасных эмитентов — одна функция `compareIssuerTokens`; Find an asset даёт подсказки по крипто из того
  же поиска; в балансах кошелька непроверенные токены последними; watchlist и MCP ранжируют как пикер (MCP: `includeUnverified`).
- После ревью Codex (обычный режим: Daybreak Blue на аккаунте недоступен): непроверенные при `unverified` — всегда последними; Find an
  asset ставит покупку от выбранного токена; `held` до 200; адрес в любом регистре. Проверки: lint, typecheck, тесты 3150/920/228,
  сборка, e2e mock+mobile 251/251, браузер 1280/360 (`docs/media/token-search/`).
- «picked» в одиночном пикере сравнивает с исходной сетью — это верно (value принадлежит ей), не менял. Дизайн пикера не тронут.

**Что дальше**
- Ревью PR владельцем.

**Открытые вопросы**
- Ранг крипто (CoinGecko) и ранг компании — одна шкала: в смешанном списке Apple (1) стоит рядом с BTC. Устраивает ли так?

## 2026-12-19 09:10 — Claude Code (Opus 5.5), `feat/basket-by-chain`: merge main (#90) и замечания security-ревью PR #84

**Что сделано**
- Влит `github/main` (2b8fc7d): редактор корзины из #90 — основа; «By chain» встроен в него (заголовки колонок списка скрыты в этом виде).
- Тест фиксирует `[...LANE_RUNNABLE]` = `["relay"]` (фондер платит только через Relay).
- MCP `preview_chain_lanes`: вместо «can run now» — «runs only when cross-chain transfers are switched on»; тест.
- Скриншоты обновлены.

**Что дальше**
- Ждёт merge владельца.

**Открытые вопросы**
- Нет новых.

## 2026-12-19 07:40 — Claude Code (Opus 5.5), `feat/basket-by-chain`: исправления по ревью PR #84

**Что сделано**
- Корзина, где все токены на одной не-домашней сети, теперь получает расчёт (весь инвестируемый объём уходит туда).
- Стоимость переноса считается как у фондера: маршруты `LANE_RUNNABLE` (Relay), долг копится до минимального перевода в лимите;
  без такого маршрута — пометка «priced only». Убрано «moves now»: строка говорит «остаётся / должно другим сетям» и что перевод
  идёт только при включённых переключателях.
- Монета депозита — та, что берут стратегии на этой корзине (их trigger-список), иначе первая доступная. Подпись — «batch», не «deposit».
  Ошибка превью (например `chain_disabled`) показывается причиной.
- `/api/crosschain/lanes/preview` и мок помечают Relay исполнимым, как фондер (`LANE_RUNNABLE` в shared; фондер и routes-strategies
  используют ту же константу, значение прежнее). Тесты: server `lanes/api.test.ts` (сначала падал), web `basket-by-chain.test.ts`.

**Что дальше**
- Ждёт ревью/merge владельца.

**Открытые вопросы**
- `test/lanes/funder.test.ts` «counts a day's transfers…» падает и на main без этих правок (зависит от времени суток; рядом ветка
  `fix/tests-midnight`).

## 2026-12-19 00:55 — Claude Code (Opus 5.5), `feat/basket-by-chain`: «By chain» в редакторе корзины (#63)

**Что сделано**
- Редактор корзины: переключатель «List | By chain» (только для корзины на нескольких сетях). Вид «By chain» только для чтения:
  сети с долей, активы с причиной выбора сети от движка (та же строка размещения), для каждой другой сети — сколько стоит перенос её
  доли при типичной пачке (`previewLanes`; ждущая доля — по её минимуму), стейблкоины «остаются там, куда пришёл депозит», строка
  «что остаётся, что уходит сейчас, что ждёт». Подсказка: сеть меняется только сменой актива или эмитента (ADR 0002).
- Чистая логика `apps/web/src/features/baskets/by-chain.ts` + `test/basket-by-chain.test.ts`; e2e `e2e/mock/basket-by-chain.spec.ts`;
  скриншоты `docs/media/basket-by-chain/`; `docs/design/cross-chain-ux.md` обновлён (Built / Not built).
- Правила размещения и логика весов не менялись.

**Что дальше**
- PR «Refs #63»; затем #28 (пикер: несколько токенов сразу, BNB на BSC, bStocks) на ветке `feat/picker-multi`.

**Открытые вопросы**
- Q1–Q3 из дизайн-дока по-прежнему у владельца.
## 2026-12-19 02:10 — Claude Code (Opus 5.5), `fix/lane-wallets-unassigned`: правки по ревью PR #87

**Что сделано**
- Влит `github/main` (#55, #88 — исправлен полуночный `funder.test`).
- Кошельки закрытых стратегий (основной и полосы) — в новой группе «Closed strategies» с бейджем Archived, без Attach и Sweep;
  e2e «keep» в `delete-strategy.spec.ts` теперь ждёт карточку там, а не в «Unassigned».
- Кошелёк полосы: нет «Отправить всё» и «Сделать основным»; обычная отправка показывает строку «The pot of <стратегия> is on this
  wallet…». `usesWallet` (депозитный кошелёк или полоса) — в получателях отправки и на главной (кошелёк полосы не «без стратегии»,
  без подсказки «чем платить»). Sweep по-прежнему только на кошельки, где стратегия принимает депозиты.
- Серверный тест вместо `it.fails`: «documents bug: …» явно ждёт 409 `lane_wallet_taken`.
- Unit: закрытая стратегия с полосами, кошелёк без ключа, открытая стратегия поверх закрытой, `usesWallet`.

**Что дальше**
- Как в записи ниже.

**Открытые вопросы**
- Как в записи ниже (серверная защита вывода с кошелька полосы — у владельца). В диалоге отправки режим «All» остаётся: прячется
  только пункт меню.

## 2026-12-19 01:10 — Claude Code (Opus 5.5), `fix/lane-wallets-unassigned`: кошельки полос не «Не привязанные» (#12, шаг 1 `wallet-model.md`)

**Что сделано**
- `groupWallets` читает `strategy.lanes`: кошелёк полосы (BNB, Solana у мультисетевой стратегии) теперь в «Кошельки стратегий» с
  бейджем сети и строкой «Additional network of: <стратегия>», без Attach и без Sweep («Отправить всё» — обычная отправка, как с
  кошелька стратегии). Сначала падающий unit-тест (`test/wallet-groups.test.ts`), e2e на моке (`wallet-groups.spec.ts`).
- Карточка «Получить» по-прежнему не предлагает кошелёк полосы (он зачисляет только стейблкоины). `strategiesOf` учитывает полосы
  закрытых стратегий (бейдж «Archived»).
- Сервер не менялся. Подтверждено тестом (`it.fails` в `apps/server/test/lanes/lane-wallets.test.ts`): общий кошелёк, получивший
  полосы через правку корзины, блокирует сохранение второй стратегии (409 `lane_wallet_taken`).
- Скриншоты: `docs/media/lane-wallets/`.

**Что дальше**
- Шаги 2–3 дизайна `wallet-model.md` после решения владельца.

**Открытые вопросы**
- СРОЧНО в QUESTIONS.md: `POST /api/withdraw` выводит с кошелька полосы что угодно (нет проверки кредитов); общий кошелёк + полосы;
  подсказки основного кошелька предлагают кошельки полос.
- Не моё, но красное: `apps/server/test/lanes/funder.test.ts` «starts again the next day» падает 19.12 по UTC — тест двигает
  `clock`, а `bridge_ops.created_at` пишется по реальным часам; в другие дни проходит. Не трогал.
## 2026-12-19 — Claude Code (Opus 5.5), `ui/basket-refinement`

**Что сделано**
- В main перенесён коммит 23af2fc из `codex/basket-ui-refinement` (редактор корзины и подборщик токенов по сетям), без конфликтов.
- Проверки: biome ci, typecheck, web 918, сборка, e2e mock+mobile 251/251; браузер 1280 и 360 px, консоль чистая
  (`docs/media/basket-refinement/`).

**Открытые вопросы**
- Сеть теперь выбирается в строке токена владельцем; ADR 0002 говорит, что сеть выбирает движок. Обновить ADR под это решение.

## 2026-12-19 — Claude Code (Opus 5.5), `ui/compact-activity-status`

**Что сделано**
- Перенесены недостающие UI-правки 8c902d6 из `codex/account-menu-redesign`: в Activity › Technical details строка транзакции —
  подпись и короткий хеш-ссылка в обозреватель (без кнопки копирования), список компактный с прокруткой после ~8 строк; из шапки
  стратегии убран значок режима (live). Часть 8c902d6 про газ на Home не переносилась: в main уже его цветовая версия (c1e0420, #77).
  Конфликт импортов в activity-details с кодами ошибок (#78) снят, чип кода остаётся.
- Проверки: biome ci, typecheck и тесты web 916, сборка, e2e mock+mobile 245/245; браузер 1280 и 360 px, консоль чистая, скриншоты
  `docs/media/compact-activity/`.

## 2026-12-19 01:10 — Claude Code (Opus 5.5), `feat/buy-step-timing`: замер времени покупки по шагам и подсказки в Connections (#61, шаг 1)

**Что сделано**
- Замер (вариант 0 из `docs/design/buy-speed.md`): `engine/step-timing.ts` (StepClock, в памяти) считает по каждой транзакции quote,
  simulate, sign, send, confirm, паузы между шагами (`tick` — цикл/опрос 1,5 с, `retry` — пауза повтора), `handoff` до первого шага,
  и «из них» `pacing` (очередь Jupiter) и `rpcWait` (кулдаун 429, раунды, очередь RpcPool) через `lib/wait-meter.ts` (AsyncLocalStorage).
  Порядок, повторы, подпись и денежные записи не тронуты: только обёртки-таймеры вокруг тех же вызовов.
- Подтверждённая покупка/пересылка пишет debug-событие `executor.timing`; трасса пачки (`/api/activity/trace/:id`) отдаёт `timing` —
  медианы по покупкам и по пересылкам (`shared/buy-timing.ts`). В панели — свёрнутая строка «Time per buy · N s» под покупками.
- Connections: строка на Solana RPC (пока публичный) и на ключе Jupiter (2,1 с без ключа, ~4,2 с на покупку; 1,1 с с ключом;
  числа из `JUPITER_MIN_INTERVAL_MS`, перенесён из jupiter.ts в shared). Доку дописан раздел «Reading the measurement».
- Тесты: unit (StepClock, медианы, отчёт ожиданий RpcPool и Jupiter), интеграция (трасса с timing), e2e (детали пачки, подсказки).

**Что дальше**
- После дня реальных пачек на Pi прочитать `timing` (как — в доке) и решить про шаги 2–4. Не сделано: ссылка из строки
  прогресса `rate_limit` в Settings › Connections; ожидания EVM RPC отдельно не меряются.
## 2026-12-19 07:50 — Claude Code (Opus 5.5), `feat/picker-multi`: e2e на ссылку Ondo (ревью PR #85)

**Что сделано**
- `stock-issuer-link.spec.ts` проверяет и ссылку Ondo (`https://ondo.finance/global-markets`) рядом с xStocks и bStocks.

**Что дальше**
- Ждёт merge владельца.

**Открытые вопросы**
- Как в записи ниже.

## 2026-12-19 01:20 — Claude Code (Opus 5.5), `feat/picker-multi`: остаток #28 — ссылка на эмитента акции

**Что сделано**
- Сверка #28 с main: большой пикер (#74/#65), несколько токенов за раз, «bnb» на BSC (держится как WBNB), bStocks как третий эмитент,
  поиск по компании — уже в main (#31, #74), покрыто `e2e/mock/token-picker.spec.ts` и `catalog-filters.spec.ts`.
- Построено безопасное оставшееся: в деталях токенизированной акции ссылка «About {issuer}» на страницу эмитента
  (`PROVIDER_URL` в `lib/stocks.ts`, источники проверены 2026-12-19). e2e `stock-issuer-link.spec.ts`, скриншоты
  `docs/media/stock-issuer-link/`.

**Что дальше**
- PR «Refs #28». Остальное в #28 — решения владельца или внешние данные: настоящая монета или WBNB в корзине (и строка монеты на
  Solana), `transferRuleRisk` для bStocks (доверие), фид остановок bStocks, множитель в `balanceOf`, документация `type=3`, листинги HK.

**Открытые вопросы**
- Те же, что в #28 (уже записаны в issue).
## 2026-12-19 00:55 — Claude Code (Opus 5.5), `fix/tests-midnight`: тесты, зависящие от времени суток, и флейк catalog-filters

**Что сделано**
- Сервер, `test/lanes/funder.test.ts` (CI shard 3/3): дневной лимит фандера считал день по своему часам (`now`), а `bridge_ops.created_at`
  ставился по настоящим — тест падал весь день после 2026-12-18, не только в полночь. Фандер теперь датирует операцию своими часами
  (`insertBridgeOp` принимает `createdAt`); новый тест сначала падал. В проде часы одни и те же — поведение не меняется.
- e2e-мок: часы страницы для проектов mock/mobile стоят на 2026-12-17 12:00 UTC (fixture-опция `pageTime`, `E2E_PAGE_TIME`
  сдвигает её). Мок датирует данные от часов страницы, поэтому «Today» в activity больше не зависит от запуска.
- catalog-filters: причина — `FilterChips` отдаёт фокус соседнему чипу, когда список перерисуется; на медленной машине это
  происходило уже после того, как фокус ушёл в панель фильтров, фокус уходил наружу и Radix закрывал поповер. Теперь фокус
  передаётся только если он ещё у чипов или потерян. Новый e2e-тест с CPU throttling 6× падал 4/4, после — проходит.
- Поиск: сервер со сдвинутыми часами (23:59:20 → через полночь, 00:00:05) и с пробой «каждый тест стартует за 5–1500 мс до
  полуночи»; web/mcp юнит-тесты в UTC в 23:59:58 и 00:00:03; весь e2e при 00:00:10, 23:59:45, 12:00. Других зависимых тестов нет
  (падения пробы — артефакты подмены часов: mtime файлов, пейсинг по Date).

**Что дальше**
- PR в main, ревью.

**Открытые вопросы**
- Нет.

## 2026-12-18 23:40 — Claude Code (Opus 5.5), `docs/tunnels`: исправления по ревью безопасности PR #70

**Что сделано**
- Дизайн: слушатель туннеля — allowlist (эндпоинт MCP и сопряжение), только bearer-токены, cookie игнорируются; Funnel открывает
  порт целиком (проверено по kb/1223/funnel), поэтому панель на Serve 443, Funnel — свой порт на слушатель туннеля; через Cloudflare —
  только `read`; отдельный бакет лимитов на слушатель; адрес клиента только из заголовка провайдера или крайнего правого XFF, не для
  авторизации; сопряжение: секрет запроса (хэш) + код для показа (не секрет), лимит и не больше 5 ожидающих; смягчено про Host-проверку.
- `config.ts`: loopback-имя в любом написании (`[::1]`, регистр, порт) не считается именем туннеля; тест.
- Проверки: ci:lint, typecheck, server-тесты.

**Что дальше**
- Как в записи ниже: ждёт одобрения дизайна.

**Открытые вопросы**
- СРОЧНО в QUESTIONS.md: проверить, не работает ли ручной туннель на сервере с `DIVERSIFY_AUTH=none`.

## 2026-12-18 23:10 — Claude Code (Opus 5.5), `docs/tunnels`: дизайн туннелей для панели и MCP (#69, направление 10)

**Что сделано**
- `docs/design/tunnels.md`: проблема, таблица вариантов (Cloudflare quick/named, Tailscale Serve/Funnel, ngrok, frp, WireGuard+VPS,
  без туннеля) с фактами из официальных доков (ссылки, прочитано 2026-12-18), компромисс «централизация против некастодиальности»
  (кто видит открытый текст: Cloudflare и ngrok — да, Tailscale — нет), модель доступа (отдельный порт для туннеля, действия только
  с машины, сопряжение по коду в локальной панели, отзыв, `access.audit`), фазы 0–4, риски.
- Рекомендация: по умолчанию без туннеля; панель — только Tailscale Serve; облачные MCP-клиенты — Funnel только на путь MCP (после
  направления 9); Cloudflare named + Access — документированная альтернатива; сервер сам туннель не запускает (сайдкар).
- Флаг `DIVERSIFY_TUNNEL` (по умолчанию false): ничего не открывает, при `true` не даёт стартовать без `DIVERSIFY_AUTH=wallet`,
  `DIVERSIFY_COOKIE_SECURE=true` и не-loopback имени в `DIVERSIFY_ALLOWED_HOSTS`. Тесты `config-tunnel.test.ts`; README, `.env.example`,
  THREAT_MODEL.
- Проверки: `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test` (server 3054, web 883, mcp 203) — зелёные.

**Что дальше**
- Ждёт одобрения дизайна владельцем; затем фаза 1 (отдельный слушатель, список local-only, лимиты по клиенту, аудит).

**Открытые вопросы**
- В `docs/tasks/QUESTIONS.md` (направление 10): провайдер, панель через терминирующий TLS туннель, список local-only, максимальный
  scope удалённого клиента, включение туннеля из панели, судьба ручного туннеля на сервере.
## 2026-12-18 23:55 — Claude Code (Opus 5.5), `docs/cross-chain-ux`: правки по ревью PR #71

**Что сделано**
- Q1–Q3 перенесены в сам док (раздел «Decisions for the owner»), ссылки на `docs/tasks/QUESTIONS.md` убраны (его нет в ветке).
- `laneMoveGate` принимает `active`: приостановленная или закрытая стратегия не финансируется (как `startLaneTransfer`), строка
  «The strategy is not active: owed money waits.» без ссылки. `lanesOff` переименован в «Automatic lane transfers are off» (переключатель
  глобальный). Комментарий к `live`: сервер всё равно решает по каждому переводу.
- `lane-moves.tsx`: текст через `gateText` (switch с проверкой `never`), один источник `strategy.lanes`.
- Тесты: unit 6 (неактивная стратегия), e2e 5 (живой режим с лимитами, аварийная остановка без ссылки).

**Что дальше**
- Как в записи ниже: ответы владельца на Q1–Q3.

**Открытые вопросы**
- Q1–Q3 в доке.

## 2026-12-18 23:30 — Claude Code (Opus 5.5), `docs/cross-chain-ux`: кросс-чейн стратегии и корзины, дизайн и показ (#63)

**Что сделано**
- Дизайн-док `docs/design/cross-chain-ux.md`: проблема; корзина «по сетям» как вид выбора движка (не ручной выбор сети); как
  стратегия показывает полосы и кошельки; где включаются переводы и их лимиты; подтверждение первого перевода (что, откуда/куда,
  сколько, комиссия и её источник); макеты 1280 и 360 px; варианты A–D; риски; три решения владельцу (Q1–Q3).
- Только чтение, в панели: под «Pot by chain» строка о переводах между сетями (выключены / какой переключатель держит / вкл. на
  бумаге / вкл. с лимитами) со ссылкой на Settings › Cross-chain (`lane-gate.ts` `laneMoveGate`, порядок как у серверного
  `startBlocker`, `lane-moves.tsx`); в «All assets and basket history» блок «Basket by chain»: доля, токены и кошелёк каждой полосы
  (`lane-map.tsx`). В `strategy-overview.tsx` только 4 строки; ни один переключатель и лимит не меняется.
- Тесты: `test/lane-gate.test.ts` (5), `e2e/mock/lane-moves.spec.ts` (3). Скриншоты в `docs/media/cross-chain-ux/`.
- Проверки: `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test` (server 3047, web 888, mcp 203; mcp `bin.test.ts` один раз упал по
  таймауту под нагрузкой, отдельно 3/3), сборка web, e2e mock+mobile 220/223: layout и catalog-filters прошли при повторе,
  `connections: Test runs once per press` падает и на коде `main` (не связано с веткой).

**Что дальше**
- После ответов владельца на Q1–Q3: переключатель на стратегию, состояние «предложение» у фандера и диалог первого перевода
  (сначала падающие тесты, денежная логика), вид «By chain» в редакторе корзины поверх #65/#66.

**Открытые вопросы**
- Q1–Q3 в `docs/design/cross-chain-ux.md`, раздел «Decisions for the owner».
## 2026-12-19 00:10 — Claude Code (Opus 5.5), `docs/liquidity`: правки по ревью PR #72

**Что сделано**
- Чип «thin» больше не показывает фразу readiness (thin укладывается в лимит); совет в чипе только для «none» без заполнения и не для
  thin-статусов; такой чип называется как статус («No market here»), «Not buyable» остаётся для заполнения дороже лимита.
- NO_BUY_ROUTE из замера → новый ключ `no_buy_quote` (мягче: «нет маршрута или майданчик отказал»); в доке перечислены все причины
  (no route, TOKEN_NOT_TRADABLE, quote_rejected, token account); строка NO_SELL_ROUTE уточнена; #64 → #72; комментарий `liquidity.status`.
- Группа readiness `no_route` называется «No market here» (en/uk); thin-совет readiness без обещания «частями» (только после замера).
- «Edit basket» и сеть берутся из корзины, где лежит токен (ротация корзин), без ссылки, если токены в разных корзинах.
## 2026-12-19 00:30 — Claude Code (Opus 5.5), `feat/batch-progress`: правки по ревью PR #73

**Что сделано**
- Лента читает настройки и транзакции «в пути» один раз на запрос (`summaryContext`), а не на каждую пачку.
- Аварийная остановка точнее: `kill_switch` — только `pending`-покупка при включённой остановке, `held` и покупка, которую
  остановка припарковала у подписи («Not signed: …» / «Signed, not sent: …», последняя больше не считается «подтверждается»).
  `quoted`/`simulated` при остановке показываются как «покупается» (executor доводит их до подписи).
- Новая причина `wallet_busy`: шаг пора делать, но у кошелька есть чужая транзакция, которая может быть в сети. Захват кошелька
  мостом/фандером (память executor'а, `walletsHeldByOthers`) отсюда не виден — отмечено в коде.
- Тест среза в реальном порядке (пауза до подписи, возврат после подтверждения); тесты на остановку и `wallet_busy`.
- Док: `held` охраняет повторную отправку и проверку expire; отправленная транзакция опрашивается раз в ~1.5 с, а не 50 мс.
## 2026-12-19 00:30 — Claude Code (Opus 5.5), `feat/mcp-tools`: правки по ревью безопасности PR #80

**Что сделано**
- `apikey.audit`: повторные отказы одного ключа сворачиваются в одну строку со счётчиком; у этих строк свой лимит (10 000),
  поэтому поток от ключа не вытесняет аудит хранилища, входа и настроек; ключ ниже admin видит в `/api/events` и потоке только свои.
- Путь без маршрута в журнале: одна строка, без управляющих символов, до 200 знаков.
- MCP: `structuredContent.untrusted` при стороннем тексте; заголовки стратегий в списке ресурсов помечены «…».
- Тесты сначала падали, теперь: server 3074 (+1 skipped), mcp 228; ci:lint, typecheck зелёные.

**Что дальше**
- Решение владельца по подтверждению денежных действий (QUESTIONS.md).

**Открытые вопросы**
- Нет новых.

## 2026-12-19 01:00 — Claude Code (Opus 5.5), `feat/mcp-tools`: MCP — новые инструменты и строже права (#68)

**Что сделано**
- Сверка со спецификацией MCP `2026-07-28` и SDK 1.32.2 (даты и ссылки в `docs/design/mcp.md`), дизайн-док: что есть, пробелы,
  план, модель прав, предложение «запросы на действие» для подтверждения владельцем (не построено).
- `apps/mcp`: 8 инструментов чтения с `outputSchema` — `list_strategy_lanes`, `list_lane_transfers`, `get_lane_transfer`,
  `get_cross_chain_capabilities`, `lookup_error_code`, `preview_next_split`, `get_activity_trace`, `list_basket_changes`.
  Ресурсы `diversify://error-codes[/{code}]`, `diversify://strategies[/{id}]`, `diversify://baskets`; промпты `diagnose_failure`,
  `review_lanes`. Ошибки инструментов несут `dvfCode` (только для отказов движка, не для сбоев связи MCP↔API).
- Все инструменты задают четыре подсказки; `run_strategy_now`/`execute_run` — `openWorldHint`. У каждого инструмента минимальный
  scope; MCP читает `/api/whoami` и показывает только разрешённые (до ответа — только чтение; `get_permissions` включает остальные).
- Правила для агента в начале гайда и в README (тест держит их одинаковыми).
- Сервер: каждая запись API-ключом (и отклонённая) — событие `apikey.audit` (id ключа, scope, метод, маршрут, параметры, статус);
  `GET /api/crosschain/bridges?open=&strategyId=` фильтрует до лимита 200 строк.
- Ревью Codex (Cyber-модель недоступна, стандартный режим): исправлены совет «повторить» после таймаута записи, paper и
  гарантированный минимум в трассе, обрезка списка переводов, провайдеры в промпте полос.
- Проверки: ci:lint, typecheck, web build; тесты mcp 227, web 887, server 3070 (+1 skipped). UI не менялся — e2e не гонял.

**Что дальше**
- Решение владельца по подтверждению денежных действий (QUESTIONS.md), затем серверные «запросы на действие» и инструмент статуса.
- `outputSchema` для старых инструментов по одному; инструменты ленты активности и источников финансирования.

**Открытые вопросы**
- Какие действия ключа требуют одобрения владельца (A/B/C в `docs/tasks/QUESTIONS.md`), рекомендация B.
## 2026-12-19 00:50 — Claude Code (Opus 5.5), `feat/error-codes`: правки по ревью безопасности PR #78

**Что сделано** (на каждую правку сначала падающий тест)
- `redactSecrets` снова режет адрес через парсер URL (как раньше) и никогда не оставляет больше, чем старая версия (`user:SEC/RET@`,
  `a.io\SECRET`); маскирует токен бота без схемы, `x-api-key:`, `"apiKey":"…"`, `auth=`, `password=`.
- Классификатор: «Could not find any route» — `DVF-BUY-001`; порядок: тексты программ → код движка → тексты провайдеров → RPC-код
  движка → общие тексты; HTTP-статусы только в контексте (`HTTP 503`, `Status: 429`, `(429)`), суммы не путаются; Anchor
  `Error Number: 6001` — проскальзывание.
- Причина в Telegram и `error`/`errorDetail` в API редактируются при чтении (хранимое не менялось). Справка: битый `#%E0` не роняет страницу.
- Имена API каталога не менялись (#68 стоит на этой ветке). Проверки: ci:lint, typecheck; server 3066, web 887, mcp 204.

**Что дальше**
- Как в записи ниже.

**Открытые вопросы**
- Нет новых.

## 2026-12-18 23:30 — Claude Code (Opus 5.5), `docs/liquidity`: ликвидность — что сделано и как показать (#64)

**Что сделано**
- `docs/LIQUIDITY.md`: простыми словами, что делают замер ликвидности, placement и проверки перед покупкой для крипты, акций,
  стейблов и мостовых копий; таблица PR (#36…#58); все статусы движка (tradability, readiness + коды hold, грейды чипа, каталог) →
  статус владельца, смысл, действие, где в панели; разбор KYIVx.
- `packages/shared/src/liquidity-status.ts`: чистое отображение статус → ключ, тон, действие, английские слова (тест
  `apps/server/test/liquidity-status.test.ts`). Панель: переводы `liquidity.status.*` (en = shared, тест
  `apps/web/test/liquidity-status.test.ts`), в «Token readiness» под группой «внимания» сразу строка смысла и действия + ссылка
  «Edit basket» (`/strategies/baskets?edit=<id>`); в таблице чипа ликвидности то же для none/thin. Движок не менялся.
- Мок: KYIVx на Solana в корзине `b_sol` (no_route), e2e `e2e/mock/liquidity-status.spec.ts`, скриншоты `docs/media/liquidity-statuses/`.

**Что дальше**
- Владелец: вопрос в `docs/tasks/QUESTIONS.md` (уведомление/перераспределение после долгого no_route).
- При слиянии с #67 (коды ошибок): связать коды с ключами статусов, файлы не пересекаются.

**Открытые вопросы**
- См. QUESTIONS.md, #64.
- Нет.

## 2026-12-18 23:40 — Claude Code (Opus 5.5), `feat/batch-progress`: прогресс пачки в панели и дизайн ускорения (#61)

**Что сделано**
- `packages/shared/src/batch-progress.ts`: чистая `batchProgress()` — куплено / осталось / не куплено, начало и конец, что пачка
  ждёт сейчас и почему (`buying`, `confirming`, `delivering`, `rate_limit`, `network`, `retry`, `market_closed`, `gas`, `vault`,
  `kill_switch`, `liquidity_slice`) и до когда. Читает то, что executor уже пишет: статус, `error`/`errorCode`, `next_attempt_at`,
  `not_before`; пауза среза (ADR 0004) — из `liquidity-pace` (`sliceWaitsUntil`), только если её поставила покупка этой пачки.
- `BatchSummary.progress` (необязательное поле) считает `summarizeBatch` в `engine/trace.ts`; лента активности отдаёт его.
- Панель: под строкой идущей пачки тонкая полоса и одна строка «2 of 4 bought · 4 min · Confirming WIF on chain»; на 360 px
  причина переносится на свою строку. en/uk. Мок: две идущие пачки (Solana — подтверждение, Ethereum — акция ждёт рынок США).
- Тесты: unit 13 (`apps/server/test/batch-progress.test.ts`), интеграция 2 в `activity-trace.test.ts`, e2e в `e2e/mock/activity.spec.ts`.
  Скриншоты: `docs/media/batch-progress/`.
- Часть B (только дизайн): `docs/design/buy-speed.md` — замер по шагам, подсказки свой RPC/ключ Jupiter, переводы одной
  транзакцией, параллельные ноги; риски для денежных инвариантов, рекомендация.

**Что дальше**
- Решение владельца по `docs/design/buy-speed.md` (вопросы в `docs/tasks/QUESTIONS.md`, 2026-12-18, #61).

**Открытые вопросы**
- Флейки под нагрузкой: `mcp/test/bin.test.ts`, `server/test/reference-prices.test.ts` (по отдельности зелёные).
## 2026-12-19 00:10 — Claude Code (Opus 5.5), `fix/deposit-display`: правки по ревью PR #75

**Что сделано** (сначала падающий тест на каждое поведение; движок не менялся)
- Прибыл/возвращён перевод полосы решается по кредиту с `transferred_from`: кошелёк назначения — arrived, исходный — refunded
  (оба проходят SETTLED → DELIVERED; раньше возврат показывался «прибыл»).
- PLANNED/APPROVED — «отложено» («перевод запланирован, ничего не отправлено»); RECOVERY_REQUIRED/REQUOTE_REQUIRED — новый
  статус `stopped` («ждёт вас»); в `inTransitUsd` только реально отправленные состояния.
- Купленная доля, которую вернула несостоявшаяся покупка (`settleUnspent`), показывается как `returned` по доле возврата в батче.
- Стратегия на паузе: нет «следующей покупки»; стратегия, созданная после депозита, в его разбивке не появляется.
- Миграция v21: индекс `bridge_ops_strategy` (тест плана запроса); тесты миграций ждут v21.
- Мок: стратегия с полосами берёт USDT/USDC на любом кошельке полосы (раньше на Solana/BSC не брала), пыль делится по сетям,
  `cash` с веткой tokensHere как на сервере; новый `test/mock-deposit-split.test.ts`.
- Проверки: ci:lint, typecheck; server 3064, web 886, mcp 203; сборка web; e2e — см. PR-комментарий.

**Что дальше**
- Ревью и merge владельцем. Если другая ветка тоже добавит миграцию v21 — перенумеровать при слиянии.
## 2026-12-19 02:20 — Claude Code (Opus 5.5), `feat/basket-screen`: правки по ревью PR #79, в ветку влита исправленная #74

**Что сделано**
- В `feat/basket-screen` влита исправленная `feat/asset-picker` (merge: force-push запрещён правами, rebase не публиковался).
- «Test networks» раскрыт всегда, пока сеть корзины тестовая (и когда черновик восстановлен уже после открытия окна).
- У сохранённой корзины сеть — `fieldset` с подписью «Chain», «Fixed once the basket exists» читается как её описание.
- `basket-networks.spec.ts`: черновик на симуляторе открывается с раскрытым «Test networks»; ожидания без `isVisible().catch()`.
- Проверки: biome ci, typecheck, web 891, e2e mock+mobile 222/222 (до перехода на fieldset; после — basket-networks и mobile 13/13).
- Сервер не менялся. В `docs/tasks/QUESTIONS.md`: смена сети сохранённой корзины через `PUT /api/baskets/:id`; сеть первой против
  ADR 0002.

**Что дальше**
- Merge #74, затем #79 — решение владельца.

**Открытые вопросы**
- Два вопроса выше в QUESTIONS.md.

## 2026-12-19 00:40 — Claude Code (Opus 5.5), `feat/basket-screen` (поверх `feat/asset-picker`, PR #74): экран создания корзины (#66)

**Что сделано**
- Сеть корзины — не выпадающий список, а выбор на виду (`basket-chain-field.tsx`): Ethereum, BNB Chain, Solana сегментами;
  Sepolia, BSC Testnet, Solana Devnet и симулятор — под свёрнутым «Test networks» (раскрыт, только если сеть корзины тестовая).
  У сохранённой корзины сеть показана текстом «· Fixed once the basket exists», выбора нет.
- Порядок формы: имя и сектор, сеть, веса, описание (необязательное — в конце). Смена сети, как раньше, очищает токены строк.
- e2e: новый `basket-networks.spec.ts`, проверка 360 px в `mobile.spec.ts`; выбор сети в `token-picker`, `issuer-fallbacks`,
  `real/owner.spec.ts` переведён на радиокнопки.
- Скриншоты: `docs/media/basket-screen/`.

**Что дальше**
- После merge #74 — переоткрыть этот PR на main без промежуточных коммитов (или merge по порядку).
## 2026-12-19 01:30 — Claude Code (Opus 5.5), `feat/asset-picker`: правки по ревью PR #74

**Что сделано**
- Группы по типу — только во «Все» без поиска (`pickerGroups`): при поиске ближайшее совпадение первое, Enter выбирает его.
- Метка ликвидности: пока ответ идёт — заглушка; отказ (429, 404, офлайн) — «Couldn't check», а не «Not measured»
  (`lookupState`, `lookupChipModel`). Строка монеты сети получает оценку и тогда, когда её wrapped-токен пришёл отдельным запросом.
- Тесты: разбиение по 40 (`lookupChunks`), состояния запроса, метка отказа, группировка. web 891, e2e mock+mobile 219/220
  (флейк `connections: Test runs once per press` под нагрузкой, отдельно зелёный).

**Что дальше**
- Пересобрать `feat/basket-screen` поверх этой ветки.
- Нет.

## 2026-12-19 00:05 — Claude Code (Opus 5.5), `feat/error-codes`: коды ошибок DVF (#67)

**Что сделано**
- Каталог `packages/shared/src/error-codes.ts` (zod): 43 кода `DVF-<BUY|FND|TX|BRG|RPC|PRV|GEN>-NNN`, у каждого тип, этап,
  повторяется ли сам, название, смысл, что делать. API для #68: `ERROR_CODES`, `errorCodeInfo`, `classifyError`, `errorCodeOf`,
  `redactSecrets` (перенесён в shared, сервер реэкспортирует; теперь режет и `wss://`, и `user:pass@`).
- Классификатор: сначала тексты площадок и программ (Jupiter 6001 = проскальзывание, «No routes found» = нет маршрута, Kyber 4008/4011,
  Relay AMOUNT_TOO_LOW, 429 агрегатора = PRV, а не RPC), затем код движка, затем общие тексты. Тесты на реальных строках и ошибках.
- Код выводится, а не хранится: `Execution.dvfCode`, `BridgeOp.dvfCode` (RECOVERY_REQUIRED = DVF-BRG-005). Ретраи и деньги не тронуты.
- Панель: чип с кодом рядом с ошибкой (детали операции, шаги пачки, перевод) ведёт на `/help/errors#<код>`; страница справки по
  областям, en из каталога, uk в `features/help/error-code-text.ts`. Telegram: «DVF-… · причина» (без DVF-GEN-000). MCP: код в строках.
- Проверки: ci:lint, typecheck; server 3060/3061 (data-files падает по таймауту и на main — нагрузка машины), web 886, mcp 204,
  e2e mock+mobile 222/222; браузер 360 и 1280, консоль чистая (`docs/media/error-codes/`).

**Что дальше**
- #68 (MCP) строит инструменты чтения каталога на этом API.
- Если код окажется неточным на проде — добавить правило с реальной строкой и тест.

**Открытые вопросы**
- Нет.

## 2026-12-18 23:40 — Claude Code (Opus 5.5), `fix/deposit-display`: как показывается новый депозит (#60)

**Что сделано**
- Найдено на dev-моке: в деталях депозита не было, куда он пошёл; «Накопление по сетям» теряло деньги в пути (кредиты, взятые
  переводом полосы, исчезали до прибытия) и не показывало `cash`; долг в пределах лимита писался «ready to move», хотя ждёт покупки
  по расписанию или включения переводов; диалог тестового депозита на кошельке полосы писал «ни одна стратегия не работает».
  Мок не делил тестовый депозит по полосам и не знал `minDepositUsd` и паузы.
- Сервер: `GET /api/deposits/:id/split` (чистая `engine/deposit-split.ts` + сбор в `routes-strategies.ts`): по стратегии —
  доля, части по сетям со статусами scheduled/bought/held/in_transit/arrived/refunded/cash/ignored/closed и причиной, пауза
  (`takesDeposit` в planner.ts — те же проверки, что и при зачислении, вынесены без изменения логики). В `state.lanes` —
  `cashUsd` и `inTransitUsd` (`store.inTransitCredits`). Денежная логика не менялась.
- Панель: блок «Where it went» в деталях депозита; пыль — одной строкой; в «Pot by chain» — cash и «в пути»; у долга — причина.
- Мок: тестовый депозит делится по полосам, пыль и пауза; пять засеянных депозитов на каждый случай (NEW_DEPOSITS),
  `b_lanes` получил 5% cash (последней строкой).
- Проверки: ci:lint, typecheck; server 3059, web 884, mcp 203; сборка web; e2e mock+mobile 223 + 4 упавших по таймауту под
  нагрузкой прошли при повторе. Скриншоты до/после: `docs/media/deposit-display/`.

**Что дальше**
- Ревью PR; при желании — тот же блок «куда пошёл» в Telegram и MCP.
## 2026-12-18 23:20 — Claude Code (Opus 5.5), `feat/strategy-wizard`: конфигуратор новой стратегии (#62)

**Что сделано**
- Дизайн-док `docs/design/strategy-wizard.md`: проблема, три варианта (степпер сверху, нумерованный рельс, одна страница с
  якорями), решение, макеты (десктоп и 360 px), риски.
- Новая стратегия идёт по шагам 1 Name → 2 Deposits → 3 What to buy → 4 When to buy → 5 Bought assets → 6 Review. Рельс:
  номер в круге, галочка у пройденного без ошибок, знак ошибки; под чертой «Optional» — Costs, Batch, Protection, Venue, Limits.
  На телефоне над выбором шага «Step 2 of 6» и полоса прогресса. Back/Next в футере (на первом шаге Close), Create только на
  Review. Review читает выбор построчно, у шага с ошибкой — её текст и «Fix»; открытие Review показывает все ошибки сразу.
  Create с ошибкой, как и раньше, открывает первый шаг с ошибкой и фокусирует поле. Сохранённая стратегия не изменилась.
- Модель шагов `wizard-model.ts` с юнит-тестами; e2e `strategy-wizard.spec.ts` (полный путь, переход к ошибке из сводки) и
  телефонный сценарий в `mobile.spec.ts`; прежние тесты создают стратегию через хелпер `createStrategy` (через Review).
- Поля, их значения по умолчанию и проверки не менялись. Скриншоты: `docs/media/strategy-wizard/`.

**Что дальше**
- Ревью владельцем PR; по желанию — помнить шаг в черновике (сейчас восстановленный черновик открывается на шаге 1).

**Открытые вопросы**
- Нет.
## 2026-12-18 23:45 — Claude Code (Opus 5.5), `ui/home-gas-status`

**Что сделано**
- Перенесены коммиты Codex 4c98928 и c1e0420 из `codex/account-menu-redesign`: на Home (Deposit addresses и Gas) строка газа —
  иконка, баланс и число свапов; отдельного значка предупреждения нет, состояние даёт цвет строки: серый — газа хватает, жёлтый —
  ниже резерва, красный — ноль или не хватает на один свап по экономному тарифу (`runway === 0`). Конфликт с 8c902d6 (его в main
  нет) снят: файлы совпадают с c1e0420 байт в байт.
- Проверки: biome ci, typecheck и тесты web (883), сборка; e2e mock+mobile 219/220 (падает `connections: Test runs once per
  press`, падает и на main). Браузер 1280 и 360 px, консоль чистая, скриншоты `docs/media/home-gas/` (states — с временно пустым
  Solana-кошельком в моке, мок не менялся).

**Что дальше**
- Коммит 8c902d6 (компактные транзакции в Activity и статус стратегии) в main не перенесён.
## 2026-12-18 23:45 — Claude Code (Opus 5.5), `feat/asset-picker`: окно выбора токенов (#65)

**Что сделано**
- Окно «Добавить токены» шире и выше (`sm:max-w-2xl`, до 48rem; на телефоне — лист снизу на весь экран).
- Во вкладке «Все» список разбит по типу: крипто, стейблкоины, акции, ETF, металлы (`groupByKind`, `tokenKind` в
  `token-picker-model.ts`, металлы только по адресу эмитента). Сеть корзины — в заголовке окна и значком на иконке каждой строки.
- Эмитент первым во второй строке (Ondo · …, xStocks · …, Tether · … для золота): на 360 px имя обрезается, эмитент нет.
- Справа — оценка ликвидности из `liquidity.ts` (точка и слова, как у `LiquidityChip`, без поповера внутри option) и пулы как контекст.
  Профили берутся `useLiquidityLookup` пачками по 40 с `check: false`: прокрутка списка ничего не ставит в очередь замеров.
- `issuerName` вынесен в `lib/stocks.ts` (вторая точка использования после «Найти актив»).
- Проверки: biome ci; `pnpm -r typecheck`; тесты server 3047 (2 таймаута под нагрузкой, отдельно зелёные), web 887, mcp 203;
  сборка web; e2e mock+mobile 220/220. Скриншоты: `docs/media/asset-picker/`.

**Что дальше**
- #66 (экран создания корзины) — ветка `feat/basket-screen` поверх этой.

**Открытые вопросы**
- В `docs/tasks/QUESTIONS.md`: группировка «по сети» против ADR 0002 (сделано: сеть корзины в заголовке, другую выбирает движок);
  метки ликвидности в списке без постановки замеров в очередь.
## 2026-12-18 23:10 — Claude Code (Opus 5.5), `feat/error-codes`: дизайн кодов ошибок (#67)

**Что сделано**
- `docs/design/error-codes.md`: где возникают ошибки сейчас, схема `DVF-<AREA>-<NNN>` (BUY, FND, TX, BRG, RPC, PRV, GEN), каталог в
  `packages/shared`, классификатор, где показывается код (API, панель, Telegram, MCP), риски.

**Что дальше**
- Каталог и классификатор с тестами, затем API, панель (страница справки), Telegram, MCP.
## 2026-12-19 — Claude Code (Opus 5.5), `fix/e2e-connections-test`: флейк «connections: Test runs once per press»

**Что сделано**
- Причина в тесте, не в панели: счётчик ставился на `window.fetch` до того, как мок (подгружается асинхронным `import`) обернул
  `fetch`; мок отвечает сам и не зовёт прежний `fetch`, поэтому счётчик видел 0 (8/10 падений, всегда `Received: 0`, ни разу 2).
- Тест теперь ставит счётчик после отрисовки приложения (оно рендерится только после `installMock`). Утверждение `toBe(1)` не тронуто.
- Проверено, что тест ловит настоящий двойной запуск: без обеих защит панели (`busy`-ref и `loading` у кнопки) — `Received: 2`.
- Проверки: спек 20/20 подряд; biome; web typecheck; web 883; e2e mock+mobile 219/220 (флейк `lane-transfers` «resolve: a refund…»
  под нагрузкой, отдельно 10/10 дважды).

**Что дальше**
- Флейк `lane-transfers.spec.ts:152` под нагрузкой — посмотреть отдельно, если повторится.

**Открытые вопросы**
- Нет.

## 2026-12-18 22:30 — Claude Code (Opus 5.5, профиль claude3), `feat/chain-lanes-funder`: общий PR #58 (полосы, ускорение Solana, UI Codex)

**Что сделано**
- Решение владельца «деньги лежат, где пришли, и двигаются, когда нужны»: доля `cash` остаётся на сети депозита; пыльный депозит
  гасится целиком; перевод полосы — за 30 мин до покупки по расписанию, при `threshold` — когда пот полосы плюс долг дойдут до минимума.
- Влита `perf/solana-throughput` (повторная отправка той же подписанной транзакции каждые ~1,5 с, без паузы между шагами кошелька,
  фоновые RPC-запросы реже к узлу, который ограничивал). Влиты UI-правки Codex `codex/account-menu-redesign` 73b55dd..da0cb88.
- Ревью (Claude, без Codex): Critical/Important нет. Исправлена Minor: фандер и полоса оценивали пыльный депозит по-разному
  (`scheduler.depositUsd` теперь общая оценка).
- Проверки: biome, typecheck; server 3047, web 883, mcp 203; сборка web; e2e mock+mobile 219/220 (флейк account «unsaved settings
  asks first» под нагрузкой, отдельно 8/8 трижды).
- Ошибка 400 «No routes found» на проде — KYIVx (Kyivstar xStock): у токена нет рынка на Solana, не баг кода.

**Что дальше**
- Владелец: решить по KYIVx (убрать из корзины или «перераспределять недоступные средства»).
- Обновление Pi — владелец сам после merge. На Pi нет своего Solana RPC и ключа Jupiter: добавить при обновлении.
- 19–20 декабря: Codex `-Cyber` по PR #58, когда будет доступ; откат Kyber на закреплённый маршрут.
- Minor ревью без исправлений: подъём `minDepositUsd` гасит уже ждущие части; кредиты, разделённые до обновления, тратят долю cash на
  токены (важно, только если у полос уже есть деньги); сумма `threshold` учитывает долг, который сейчас не может двигаться.
- Не сделано сознательно: пересылка нескольких токенов одной транзакцией и параллельные покупки (нужен отдельный дизайн).

**Открытые вопросы**
- Нет.

## 2026-12-18 21:15 — Claude Code (Opus 5.5, профиль claude3), `feat/chain-lanes-funder`: деньги остаются, где пришли, и двигаются по необходимости

**Что сделано** (три коммита поверх PR #58, не запушено; решения владельца от 18.12 по `cash`, `minDepositUsd` и переводам «в срок»)
- Доля `cash` остаётся на сети депозита (2fc760f): `laneShares` её не считает (`cashBps` — её вес), `planDeposit` кладёт её отдельным
  кредитом `reserved_for_lane = cash` (никто не тратит, никому не должна), планировщик полосы проводит такие кредиты батчем без корзины
  (`keepCash`, не считается запуском полосы). `cashHeldUsd`, `cashKept` в сверке (стейблы берутся с сети полосы) и живые цифры считают
  её один раз. Подкорзина и холдинги полосы без cash; кредит перевода тратится на токены целиком. Док: фаза 2 исправлена.
- `minDepositUsd` игнорирует депозит целиком (c843152): кто первым увидел любую часть (планировщик полосы или фандер), гасит все
  открытые части как `ignored:`, одна строка лога (`engine/dust.ts`).
- Переводы «в срок» (cfedd99): при `interval` фандер ждёт, пока следующая покупка полосы-получателя ближе `LANE_FUNDING_LEAD_MS`
  (30 мин) или уже просрочена; `per_deposit` двигает как раньше; бумага так же. Следующий запуск считает общий `nextRunOf`
  (`engine/lanes.ts`); им пользуются планировщик, состояние стратегии и фандер. Состояние говорит, когда деньги поедут.
- `threshold` (решение владельца: деньги едут, только когда полосе нужны): фандер ждёт, пока пот полосы (`scheduler.potUsd`) плюс
  всё, что ей должны со всех кошельков и монет, не достигнет её минимального батча (`minBatchOf`, формула планировщика); сумма
  считается один раз до начала переводов прохода, реальные и бумажные деньги раздельно. Причина в состоянии: «Moves when the lane's
  pot reaches $X».
- Проверки: `pnpm ci:lint`, `pnpm -r typecheck`, `pnpm -r test` — зелёные (server 3030, web 882, mcp 203); e2e и браузер не гонялись
  (панель не менялась).

**Что дальше**
- Как в записи ниже: Codex `-Cyber` по диффу PR #58 (после 19-го), merge #55, #49, затем #58 (только по просьбе владельца).

**Открытые вопросы**
- Открытые кредиты до этого изменения с долей cash внутри локального кредита потратятся на токены целиком (ветка не в проде).
- Батч «только cash» (без покупок) теперь считается в живой аналитике (`cashKeptUsdSince`); в режиме paper при реальном депозите
  он тоже попадёт в «live».

## 2026-12-18 21:05 — Claude Code (Opus 5.5, профиль claude3), `perf/solana-throughput` (от `main` @ c441357)

**Что сделано**
- Разбор замера с прода (Pi, корзина из 20 токенов, один депозит $10 = 45 мин): ноги идут по одной, каждая транзакция уходила один раз и
  ещё раз через 15 с (`REBROADCAST_MS`), а при `maxRetries: 0` нода передаёт её лидеру один раз и загруженный лидер её роняет. Около
  половины swap'ов и forward'ов не успевали до смерти blockhash (60–90 с), потом ещё 3 проверки «expired» с шагом 15 с и пересборка:
  минута на каждую.
- `SolanaDriver.rebroadcastMs = 1500` (+ необязательное поле в `ChainDriver`): executor отправляет те же подписанные байты при каждом
  осмотре ожидающей транзакции (осмотр раз в ~2 с), пока blockhash жив; заново не подписывается ничего, «expired» определяется как
  раньше. Транзакции Jupiter /execute (`signed.order`) остались на 15 с. Первая отправка идёт с RPC-приоритетом 0, повторные пишутся
  в журнал раз в минуту (`executor.resent`), неудачная повторная отправка — предупреждение `executor.rebroadcast` вместо тихого
  `catch`.
- Цикл executor'а: завершённое исполнение (confirmed/failed/skipped…) ставит следующий tick через 50 мс вместо 1.5 с (на пакет из
  20 ног и 20 forward'ов выходило ~1 мин простоя). Ожидающее цепь исполнение опрашивается как раньше.
- `RpcPool`: у эндпоинта, который выдал 429 за последние 5 мин, фоновые запросы (приоритет 2–3: скан депозитов, каталог) идут не чаще
  одного в 200 мс; срочные и здоровые эндпоинты не замедляются. Скан кошелька с 21 адресом — десятки запросов пачкой, это он
  вызывал «RPC provider is rate limiting», а cooldown после каждого 429 ждали отправки и подтверждения.
- Тесты (сначала падающие): `executor-guards` (интервал драйвера, Jupiter-ордер на 15 с, ошибка повторной отправки в журнале,
  приоритет первой отправки, цикл ускоряется только после завершения), `solana/swap` (драйвер просит 1.5 с, байты те же),
  `resilience` (спейсинг фона после 429, здоровый эндпоинт не тормозит, память о лимите гаснет). biome ci, `pnpm -r typecheck`,
  `pnpm -r test` (server 2509, web 819, mcp 199) зелёные.

**Ожидание на 20 ногах** (оценка, не замер): без потерь на expire нога = Jupiter (2 запроса по 2.1 с без ключа) + simulate + подтверждение
≈ 8 с, forward ≈ 4 с, итого ≈ 4 мин вместо 45; потолок для 20 покупок без ключа Jupiter ≈ 84 с на котировки.

**Что дальше**
- Не сделано, forward'ы одной транзакцией (-1 мин из ~4): каждый forward — своя строка `executions` (уникальный индекс `parent_id,kind`,
  свой tx_hash, статус, комиссия, отмена, трассировка). Одна транзакция на N строк требует общей записи tx у строк-спутников,
  захвата и отпускания спутников, атомарной записи подписи, деления комиссии и разбора частичного отказа в денежном пути. Нужен
  отдельный дизайн (+ Codex -Cyber), не правка по ходу. Влезает ~6 токенов с созданием ATA на транзакцию (лимит 1232 байта).
- Не сделано, параллельные ноги одного кошелька: инварианты «один шаг на кошелёк» (`busy`, `exclusive`, `held`, `inFlight`) держат
  мосты и порядок баланса; `clampToBalance` читает баланс до того, как параллельная нога его потратила; swap из SOL делит wSOL-аккаунт
  между транзакциями; выигрыш ограничен Jupiter без ключа (≈4.2 с на ногу), т.е. не более ~2×.
- Economy-переводы без priority fee — вероятный, но не доказанный вклад: у них нет compute-budget инструкций, и под нагрузкой они
  последними в очереди лидера. Главной причиной считаю отправку один раз (она бьёт и swap'ы с приоритетом medium). Разумный фикс
  только по решению владельца: для economy ставить цену порядка 1000 мкламп/CU при лимите токен-перевода (≈80 лампортов, правка
  `compileWithFeeVariants`, `estimateDeliveryFee/TransferFee`, `closeIntent`).
- Проверить на проде после деплоя: время пакета, доли `executor.expired`, `executor.rebroadcast`. Ключевой RPC в `DIVERSIFY_RPC_SOLANA`
  всё равно лучший фикс 429 (публичные эндпоинты делят лимит на IP).
- Codex `-Cyber` на этот дифф не запускался (путь отправки транзакций); ничего не запушено.

**Открытые вопросы**
- Нужен ли владельцу маленький приоритет у economy-переводов (см. выше) и ключевой Solana RPC.
- Если у владельца выставлено `confirmations` > 1 для Solana, драйвер ждёт `finalized` (~13 с на транзакцию): на проде проверить.

## 2026-12-18 21:00 — Claude Code (Opus 5.5, профиль claude3), `feat/chain-lanes-funder`: план на 19–20 декабря

**НАПОМНИТЬ ВЛАДЕЛЬЦУ в начале работы 19 или 20 декабря**
- Codex `-Cyber` по всему диффу PR #58 (`feat/chain-lanes-funder` → main) отложен: доступа к модели Daybreak Blue пока нет. Как только
  он появится — прогнать, находки проверить, Critical/Important исправить до merge.
- Откат Kyber на закреплённый маршрут при сбое сборки свопа площадки — отложен по решению владельца, вернуться вместе с Cyber.

**Ждут решения владельца** (подробно с примерами объяснено ему 2026-12-18)
- Доля `cash`: код относит её к домашней сети (`laneShares` → `itemChain(cash) = basket.chain`, при депозите на другой сети
  она уходит переводом), док `CHAIN_LANES.md` говорит «остаётся, где пришла». Рекомендация: оставить код, поправить док.
- `minDepositUsd`: `Scheduler.filterDust` игнорирует только местную часть разделённого депозита; части, отложенные под другие сети,
  уходят переводом и на месте покупаются (кредит доставки без `depositId`). Рекомендация: игнорировать все части пыльного депозита.

**Дальше**: решения выше → правки → merge #55, #49, затем #58 (только по просьбе владельца) → живой перевод с Solana на малой сумме
→ фаза 5 (CCTP Solana, докупка по всей корзине) отдельной веткой. Интерфейс Codex (`codex/account-menu-redesign`, 8 коммитов) — отдельный PR.

## 2026-12-18 20:10 — Claude Code (Opus 5.5, профиль claude3), `feat/chain-lanes-funder`: PR #58

**Что сделано**
- Влита `feat/lanes-core-fixes` (исправления ревью ядра полос: резервы под убранную сеть освобождаются меткой `released:<chain>`,
  пауза и шторм по полосе, кошелёк полосы не отдать другой стратегии, ошибка полосы на своей полосе, правка корзины не трогает
  закрытые стратегии, `minTransferUsd` для денег в пределах лимита). e2e Connections: шесть ключей.
- Проверки: biome, typecheck; server 2996, web 882, mcp 203; сборка web; e2e mock+mobile 210/211 (флейк «Test runs once per press»
  проходит отдельно и последовательно).
- Ветка запушена в github и origin, открыт PR https://github.com/hlibsuslov/diversify/pull/58 (не мержить без просьбы владельца).

**Что дальше**
- Дождаться CI PR #58; Codex `-Cyber` по диффу PR после 2026-12-19.
- Minor Kyber: откат на закреплённый маршрут при сбое сборки свопа площадки.
- Можно удалить влитые worktree: diversify-kyber, -preview, -providers, -lanes-transfers, -lanes-delivery, -lanes-panel, -lanes-fixes.

**Открытые вопросы**
- Доля `cash` (док против кода), `minDepositUsd` для частей разделённого депозита (агент: игнорировать все кредиты пыльного депозита).

## 2026-12-18 18:40 — Claude Code (Opus 5.5, профиль claude3), `feat/chain-lanes-funder`: Kyber и превью влиты, ревью и исправления

**Что сделано** (ничего не запушено, PR нет)
- Влиты `feat/lanes-kyber` (f6caca3; ключ Kyber в реестре провайдеров, применяется после перезапуска) и `feat/lanes-preview`
  (836bc47; превью следующей партии по полосам, разовый запуск с кошелька любой полосы).
- Codex `-Cyber` недоступен (нет Daybreak Blue; владелец: не использовать до 19-го). Вместо него — Claude-ревью безопасности и кода.
- Исправлено по ревью: котировка внешней EVM-площадки (Uniswap API, KyberSwap) проверяется по нашим ценам, без цены отклоняется;
  не подписывается после выключения площадки (67d2020). Перевод полосы не застревает при выключенном переключателе: истёк ордер Relay —
  FAILED, кредиты назад; закрытая стратегия больше не подписывает (43bcb82). Депозит Relay на Solana подписывается, только если
  симуляция списывает ровно сумму (9c5f222). Telegram сообщает о переводах полос и о любом мосте в RECOVERY_REQUIRED (313d25c).
- Проверки на 836bc47: lint, typecheck; server 2964, web 882, mcp 203; e2e mock+mobile 211 (в ветке превью).

**Что дальше**
- Ветка `feat/lanes-core-fixes` (`C:\Projects\diversify-lanes-fixes`): агент исправляет находки ревью ядра полос — резервы под убранную
  сеть, пауза одной полосы стопорит все, кошелёк полосы можно взять другой стратегией, подпись «не переедет» у денег в пределах лимита.
  Проверить, влить в funder, полный прогон, PR в main (не мержить).
- Minor Kyber: завышенный `amountOut` стопорит покупки на ETH/BSC, пока площадка включена (денег не теряет) — откат на закреплённый маршрут.
- Codex `-Cyber` по всему диффу после 2026-12-19.

**Открытые вопросы**
- Доля `cash`: документ говорит «остаётся, где пришла», код относит её к домашней сети — решить.
- `minDepositUsd` проверяет только местную часть разделённого депозита.

## 2026-12-18 15:00 — Claude Code (Sonnet 5.5), `feat/chain-lanes-transfers`: панель переводов полос (фаза 4) доделана

**Что сделано** (только `apps/web`, сервер не менялся; ничего не запушено)
- Activity > Transfers: переводы полос (стратегия, сети, монета, сумма, состояние, Paper) рядом с ручными мостами, требующие владельца
  и идущие сверху; на обзоре стратегии три последних перевода и ссылка на весь список; `RECOVERY_REQUIRED` показывает причину
  и «Resolve» (arrived / refunded / lost; депозит берётся из pending-депозитов кошелька, ошибки сервера внутри диалога).
- Settings > Cross-chain: «В пути» и «За добу (UTC)» против сохранённых лимитов; считается из списка мостов по правилам
  `lane-funder.ts` (live lane, не DELIVERED/FAILED/SETTLED; созданные с 00:00 UTC, кроме FAILED без `sourceTxHash`), сервер сумм не отдаёт.
- Мок: пять переводов, два held-депозита, обработчик resolve по правилам `BridgeEngine.resolveLane`; маршруты в `api-contract.ts`.
- Тесты: web 862, e2e `lane-transfers.spec.ts` (10) + телефонный в `mobile.spec.ts`.

**Что дальше**
- Влить в `feat/chain-lanes-funder` вместе с веткой доставки; Codex `-Cyber` по диффу (панель не трогает деньги: одна owner-ручка resolve).
- Telegram-сообщение о переводе полосы и живой прогон Solana-перевода по-прежнему не сделаны.

**Открытые вопросы**
- Публичный `BridgeOp` не отдаёт `usdValue` и заметку депозита: суммы лимитов считаются из `amount` и десятичных монеты (у полосы
  это доллары 1:1, как `usd` в `LaneFunder`), а список депозитов для Resolve не отличает held от прочих pending (сервер отклонит лишний).

## 2026-12-18 14:00 — Claude Code (Opus 5.5), полосы между сетями (фазы 2–4, 6), ПРИОСТАНОВЛЕНО по просьбе владельца

**Что сделано** (ничего не запушено, PR нет)
- Ветки (каждая содержит предыдущую):
  - `feat/chain-lanes-phase2` (основная папка `C:\Projects\diversify`): корзины на нескольких сетях, кошельки полос из одной
    фразы, деление депозитов USDT/USDC (`credits.reserved_for_lane`, схема v19), планировщик по полосам. Исправлено после
    ревью (4844a14): полоса не берёт кошелёк чужой стратегии; сбой одной полосы не пропускает остальные.
  - Адаптер Relay (фаза 3) влит в `feat/chain-lanes-funder` (`C:\Projects\diversify-lanes-funder`), там же фаза 4: `LaneFunder`,
    `bridge-relay.ts`, схема v20, задержка депозитов на время перевода, лимиты, бумажный режим, ручка владельца
    `POST /api/crosschain/bridges/:id/resolve`; исправлены находки аудита (поддельный статус Relay, свободные деньги, закрытие
    стратегии, вечные задержки, просроченный ордер, комиссия Solana, выключение kill switch ключом, удалён MCP `resume_trading`).
    Влита панель (`feat/chain-lanes-panel`): сеть у строк корзины, адреса пополнения по адресу, долги полос, `autoLanes` и лимиты.
    HEAD `aa55e36`: lint, typecheck, server 2777, web 819 (+панель 836), mcp 198, e2e mock+mobile 192 — зелёные.
- Остановлены на ходу (WIP-коммиты, не проверены):
  - `feat/chain-lanes-delivery` (`C:\Projects\diversify-lanes-delivery`, 44bf1a2): доставка по семействам сетей; сервер и MCP
    закоммичены агентом (d34e0c4, 062de74), WIP — mock панели.
  - `feat/chain-lanes-transfers` (`C:\Projects\diversify-lanes-transfers`, 65f4cee): список переводов полос, диалог Resolve,
    счётчики лимитов; всё WIP.

**Что дальше**
1. Доделать и проверить две WIP-ветки (lint, typecheck, `pnpm -r test`, e2e mock+mobile, экраны 1440/360), влить в
   `feat/chain-lanes-funder`.
2. Ревью диффа доставки (деньги уходят на внешний адрес), Codex `-Cyber` (был недоступен: нет Daybreak Blue, exit 6).
3. Одна PR в main, CI, слияние; удалить worktree `diversify-lanes-*` и `.claude/worktrees/agent-ab7eceee5b9395040`.

**Открытые вопросы**
- Ключ Relay (`DIVERSIFY_RELAY_API_KEY`) нужен до 2027-02-23 (закрытие `/quote/v2`).
- Лимиты по умолчанию: в пути $500, в день $1000 — подтвердить.
- Бумажный режим расходует реальные зачисления так же, как бумажные покупки; включается только при `enabled` и `autoLanes`.
- Удалён MCP-инструмент `resume_trading` (снимать kill switch может только владелец).

## 2026-12-18 20:55 — Codex, codex/account-menu-redesign

**Done**
- Redesigned the Home Price watchlist as one dialog with ticker/name search across mainnets, popular tokens, prices, and removable followed-token chips. Network, issuer and address details distinguish matching listings. Existing browser storage and the limit of 12 followed listings are preserved. UI commit `d4d22fe`.
- Verified keyboard selection, persisted entries, ambiguous USDC listings, and mobile removal. Passed 20 Playwright scenarios, 26 unit tests, Biome and the production build. Browser checks at 1074 and 360 px showed no console errors or horizontal overflow.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. [Home preview](http://127.0.0.1:5200/).

**Open questions**
- None.

## 2026-12-18 20:46 — Codex, codex/account-menu-redesign

**Done**
- Fixed the disappearing Solana network logo. The library reused SVG gradient IDs, so visible marks could reference a hidden icon at narrow widths. The shared Solana network mark now gives each instance its own paint definitions. UI commit `c1a1091`.
- Verified the icon at 1074 px in light mode and 360 px in dark mode. The production build and 16 relevant Playwright scenarios passed.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. [Wallets preview](http://127.0.0.1:5200/wallets).

**Open questions**
- None.

## 2026-12-18 20:39 — Codex, codex/account-menu-redesign

**Done**
- Exposed the stored derivation path as a node above each seed-derived wallet. The tree and its network summary show the owner-selected primary return wallet independently from strategy deposit addresses. An empty legacy wallet stays visible if selected as primary.
- Strategy deposit links use the strategy's explicit wallet assignment and any explicit additional network wallets in its response. Derivation paths describe key origin. The UI commit is `41efd67`.
- Passed 16 Playwright mock/mobile scenarios, six wallet unit tests, Biome and the production build. Reassigning Primary updates both the branch and network summary without moving the strategy's deposit label. Verified at 1074 and 360 px in the browser.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. [Wallets preview](http://127.0.0.1:5200/wallets).

**Open questions**
- None.

## 2026-12-18 18:25 — Codex, codex/account-menu-redesign

**Done**
- Centered the Deposit content inside the saved strategy dialog, with natural scrolling on narrower screens. The QR, full address, network warning and fee controls stay available. Added a wrapping opportunity for long addresses on phones.
- Added a read-only Wallet hierarchy in the middle of Wallets. It uses the existing key-source, network, wallet and strategy data, with collapsible source groups and links to existing wallet cards. UI commit `e95cf2a`.
- Thirty relevant Playwright mock/mobile tests and the production build passed. Checked Wallets and Daily BNB DeFi Deposit in the browser at 1074 and 360 px with no horizontal overflow or console errors.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. [Wallets preview](http://127.0.0.1:5200/wallets).

**Open questions**
- None.

## 2026-12-18 18:18 — Codex, codex/account-menu-redesign

**Done**
- The Home purchases chart now moves its marker and guide directly along the plotted line. The tooltip shows the nearest day's date, purchases and cumulative amount. It stays horizontally within the chart and opens below the chart on narrow layouts. Touch retains the selected day until dismissal. UI commit `962a983`.
- Verified fast pointer movement, touch selection and keyboard controls. Five Home status Playwright scenarios, Biome and the production build passed. At 1074 and 360 px the marker matched the pointer within 1 px, with no browser console errors.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. [Home preview](http://127.0.0.1:5200/).

**Open questions**
- None.

## 2026-12-18 18:13 — Codex, codex/account-menu-redesign

**Done**
- Replaced the System log filter panel with a one-line toolbar of Level and Category selects. Aligned log metadata in columns on desktop and let it wrap on phones. All event messages, repetition counts, redacted details and filter combinations remain available. UI commit `f5883c0`.
- At 1074 × 646 px the toolbar shrank from 167 to 41 px and the first screen grew from five to nine complete entries. Verified 360 px dark mode, keyboard selection, detail disclosure, and no horizontal scrolling or console errors. The production build and 11 Activity/System log Playwright tests passed.

**Next**
- Include this change from `codex/account-menu-redesign` in the combined PR. [System log preview](http://127.0.0.1:5200/activity?log=1).

**Open questions**
- None.

## 2026-12-18 18:02 — Codex, codex/account-menu-redesign

**Done**
- Centered Activity delivery statuses vertically with their action menus and kept the column aligned across rows. Restored a themed, borderless surface for top-right toasts with a soft shadow. UI commit `f342df2`.
- All 10 Activity and Attention Playwright scenarios passed. Biome, web typecheck, and the production build passed. Browser checks at 1440 and 360 px showed no console errors.

**Next**
- Include the UI commit from `codex/account-menu-redesign` in the combined PR. Preview is running at http://127.0.0.1:5200/.

**Open questions**
- None.

## 2026-12-18 13:50 — Codex, codex/account-menu-redesign

**Что сделано**
- Customize Home получил визуальную сетку и библиотеку с поиском. В заголовках карточек находятся управление порядком, шириной и скрытием. Сохранены каталог блоков, формат настроек, Undo и Reset. Изменения записываются по Done. Коммит `62d28d5`.
- Перетаскивание использует DragOverlay исходного размера, стабильные зоны вставки, пунктирный заполнитель и перестроение за 200 мс. Автопрокрутка и колесо обновляют позицию, Escape и отпускание за пределами редактора отменяют перенос.
- Прошли 9 целевых сценариев Playwright после финальной правки и 13 тестов модели раскладки. Предыдущий общий прогон прошёл все 185 сценариев mock, mobile и real. Проверены сборка, Biome, браузер на 1440 и 360 px, клавиатура и тач.

**Что дальше**
- [Локальный предпросмотр Home](http://127.0.0.1:5200/). В общий PR включать ветку `codex/account-menu-redesign` из worktree `C:/Users/Hlib/.codex/worktrees/account-menu-redesign/diversify`.

**Открытые вопросы**
- Нет.

## 2026-12-18 13:34 — Codex, codex/account-menu-redesign

**Что сделано**
- Диалоги подтверждения используют общий ConfirmDialog с вариантами default, warning и destructive. Единая разметка, клавиатурный фокус, защита от повторного запуска и состояние загрузки. Сохранены дополнительные условия подтверждения и удержание кнопки.
- Прошли 182 сценария Playwright, включая mock/mobile и реальный сервер. Проверены светлая и тёмная темы, размеры и клавиатурный фокус. Коммит `244a495`.

**Что дальше**
- Для общего PR использовать ветку `codex/account-menu-redesign`. Предпросмотр доступен на http://127.0.0.1:5200/.

**Открытые вопросы**
- Нет.

## 2026-12-18 13:13 — Codex, codex/account-menu-redesign

**Что сделано**
- Уплотнён блок Technical details в карточках кошельков. Сокращены отступы, размер иконок и высота второстепенной кнопки. Коммит `5524560`.
- Прошли Biome, typecheck и 6 сценариев Playwright для кошельков. Карточка BSC проверена в браузере на 1440 и 360 px.

**Что дальше**
- [Предпросмотр Wallets](http://127.0.0.1:5200/wallets). Для общего PR использовать ветку `codex/account-menu-redesign`.

**Открытые вопросы**
- Нет.

## 2026-12-18 01:30 — Claude Code (Opus 5.5), `feat/chain-agnostic-funding`

**Что сделано**
- Создание стратегии переведено на разделы Codex (те же панели, что у сохранённой): открывается на «Общие», кнопка «Далее»
  ведёт по General → Deposits → What to buy → When → Bought assets, Save открывает первый раздел с ошибкой. Старая длинная форма,
  рельс-сводка и список Advanced удалены. Меню аккаунта уменьшено (25rem → 20rem, мельче шрифт, иконки, строки).
- Ревью прошлой сессии (2 агента) и исправления: временные статусы площадки (429, закрытый рынок, нет данных) больше не значат
  «нет ликвидности» ни в размещении, ни в профиле, ни в советах; очередь замеров — не больше 3 своих размеров на токен,
  повтор частичного ответа, замер при покупке крупнее измеренного, защита от двух циклов; фоновое обновление каталога не тянет
  пулы, свежесть пулов по `poolsAt`; крипта с меткой моста в имени (Binance-Peg, Wormhole, …) — мостовая копия; минимум
  перевода в полосах округляется вверх; сценарий с ожидающими долями на исполнимом маршруте считается исполнимым.
- ADR 0004: покупка тонкого токена урезается до измеренной глубины в пределах лимита влияния стратегии (не ниже минимума по
  комиссии сети), остаток возвращается существующим `settleUnspent` за токеном, следующая часть через 30 мин
  (`engine/liquidity-pace.ts`). Разовые запуски и финальная инвестиция не режутся.
- Проверки: biome, tsc; server 2499, web 819, mcp 199; e2e mock+mobile 188/188, real 3/3; сборка web.

**Что дальше**
- Codex `-Cyber`: в каталоге аккаунта нет модели Daybreak Blue (exit 6), ревью не прошло — повторить, когда появится.
- Фаза 2 `docs/CHAIN_LANES.md`; правило 6 размещения учитывает маршруты, которые движок пока не исполняет (в ответе есть заметка).
- Медиана нескольких замеров перед урезанием; сравнение исполнений с котировками.

**Открытые вопросы**
- Пауза 30 мин и лимит урезания = `maxPriceImpactBps` стратегии (не 0.5% «комфорта»): подтвердить на реальных корзинах.

## 2026-12-18 00:05 — Claude Code (Opus 5.5), `feat/chain-agnostic-funding`

**Что сделано**
- Исследование ликвидности 8 агентами (4 исследуют, 4 перепроверяют): 127 токенов акций/ETF, 30 крипто и золото на трёх сетях,
  методики CMC/Kaiko/Coin Metrics. Итог `docs/research/2026-12-17-liquidity.md` (+ данные `docs/research/data/2026-12-17/`),
  ADR 0003, правило 4 в `AGENTS.md`: ликвидность доказывает котировка на размер покупки, пулы — только порог доверия.
- Код: `packages/shared/src/liquidity.ts` (профиль, оценка, советы корзине), правило ликвидности в `placement.ts`, закреплены
  XAUt0 (BNB, Solana) и PAXG Solana как мостовые копии эмитентов; очередь замеров `engine/liquidity-watch.ts` (уступает
  покупкам, 15 с между токенами, бэкофф; акции в сессию США; корзины включённых стратегий раз в 12 ч), `POST /api/liquidity`,
  MCP `get_liquidity`, `TokenMarket.poolsUsd` (пулы против стейблов и мажоров); в панели чип ликвидности в подборщике и в
  редакторе корзины, поле «Typical batch» и одна строка совета на строку.
- Слита ветка Codex `codex/account-menu-redesign` (дизайн интерфейса, inline-алерты) и его незакоммиченный последний проход по
  вкладке Deposit (из worktree `.codex/worktrees/account-menu-redesign`, файлы совпадают байт в байт). Новые экраны приведены к
  его стилю: плоские списки с разделителями, Notice/InlineAlert вместо карточек.

**Что дальше**
- Медиана нескольких замеров и гистерезис оценки (снимки расходятся на 0.04–0.25 п.п.); сравнение котировок с реальными
  исполнениями (у маркет-мейкеров last look).
- Минимальная покупка по комиссии сети в панели (`below_fee_minimum` пока не срабатывает: в панели нет оценки газа).
- Фаза 2 `docs/CHAIN_LANES.md`. Codex `-Cyber` после 2026-12-19 10:11.

**Открытые вопросы**
- Ключ Jupiter: без него очередь замеров делит ~0.5 запроса/с с покупками.

## 2026-12-17 23:30 — Claude Code (Opus 5.5), `feat/chain-agnostic-funding`

**Что сделано**
- Правила проекта: `AGENTS.md` (+ `CLAUDE.md` → `@AGENTS.md`) — деньги и «Asset placement» (владелец выбирает тип → актив →
  эмитента, движок выбирает токен и сеть по правилам), ADR `docs/adr/0002-asset-first-placement.md`.
- Алгоритм: `packages/shared/src/placement.ts` (типы crypto/stock/etf/commodity, список ETF, золото по закреплённым адресам
  Tether и Paxos, 7 правил, ранжирование по стоимости покупки: влияние + сеть + перевод денег), `engine/placement.ts`,
  `POST /api/assets/placement`, MCP `recommend_asset_placement`, в панели Baskets › «Find an asset». Документ с источниками и
  живыми данными: `docs/ASSET_PLACEMENT.md`; фазы `docs/CHAIN_LANES.md` обновлены (фаза 2 строится на подборе).
- Проверки: biome ci, tsc — ок; server 2438, web 791, mcp 195, e2e mock+mobile 173/173.

**Что дальше**
- Кнопка «проверить ликвидность» в окне подбора (запуск `get_tradability` для вариантов «Нужна проверка»; в моке нет
  `POST /tradability`).
- Фаза 2: схема v19, корзины из разных сетей, подборщик в редакторе корзины вместо выбора сети.
- Codex `-Cyber` после 2026-12-19 10:11.

**Открытые вопросы**
- Порог ликвидности 100× покупки и $50k, влияние ≤1.5%: проверить на реальных корзинах владельца.
- Источник «нативный/мостовой» для крипты (сейчас «неизвестно» и проходит правило).

## 2026-12-18 12:58 — Codex, codex/account-menu-redesign

**Что сделано**
- В Overview активы показаны иконками и тикерами, готовность записана словами без дроби. Прогноз покупки открывается внутри Overview и показывает лимит комиссии, суммы, план покупок и маршрут. Deposit разделён на колонки, все вкладки сохранённой стратегии одинакового размера.
- Прошли typecheck, Biome и 178 сценариев Playwright mock/mobile. Коммит интерфейса — `494fbb7`.

**Что дальше**
- Предпросмотр запущен на http://127.0.0.1:5200/strategies. Для общего PR включить ветку `codex/account-menu-redesign` из worktree `C:/Users/Hlib/.codex/worktrees/account-menu-redesign/diversify`.

**Открытые вопросы**
- Нет.

## 2026-12-17 23:13 — Codex, codex/account-menu-redesign

**Что сделано**
- На вкладке Deposit убраны подложки вокруг адреса и комиссий. QR-код, предупреждение о сети, адрес и копирование стоят на общей поверхности. Network fees показывает баланс и статус в одной раскрываемой строке. При нехватке монет сумма и действие пополнения видны сразу.
- Прошли Biome, typecheck, сборка, 15 тестов расчётов в интерфейсе и 177 сценариев Playwright mock/mobile. Устранены оба замечания codex review. После правок два сценария Deposit прошли по два раза. Интерфейс проверен в браузере на широком экране и на 360 px.

**Что дальше**
- [Предпросмотр стратегий](http://127.0.0.1:5200/strategies). В браузере открыта вкладка Deposit стратегии Weekly rotation from ETH and USDC.

**Открытые вопросы**
- Нет.

## 2026-12-17 23:06 — Codex, codex/account-menu-redesign

**Что сделано**
- Убран индикатор рынка США и его всплывающее окно из общей шапки. Данные рыночных сессий по-прежнему используются в расписании и готовности покупок акций.
- Прошли Biome, typecheck, сборка, 788 модульных тестов и 178 сценариев Playwright, включая сервер на симуляторе. По итогам codex review тест шапки проверяет и загрузочную заглушку, повторный прогон прошёл. Вид проверен на широком экране и на 360 px.

**Что дальше**
- [Предпросмотр Settings](http://127.0.0.1:5200/settings) открыт в браузере.

**Открытые вопросы**
- Нет.

## 2026-12-17 23:01 — Codex, codex/account-menu-redesign

**Что сделано**
- В Settings существующей стратегии десять разделов. Слева список с иконками, отметками правок и ошибок, справа поля активного раздела. По умолчанию открыт Deposits. На телефоне список закреплён над полями, действия сохранения доступны внизу окна.
- Разделы используют общий черновик. При ошибке сохранения открывается первый раздел с проблемой и фокус переходит к полю. После сброса фокус остаётся в разделе. Форма создания стратегии сохраняет прежний сценарий.
- Устранены оба замечания codex review. Прошли Biome, typecheck, сборка и 789 модульных тестов. Прошли 176 сценариев Playwright mock/mobile, после правок по ревью повторно прошли 38 затронутых сценариев. Проверены широкий экран и ширина 360 px.

**Что дальше**
- [Предпросмотр стратегии](http://127.0.0.1:5200/strategies). В браузере открыт Deposits стратегии Weekly rotation from ETH and USDC.

**Открытые вопросы**
- Нет.

## 2026-12-17 21:55 — Claude Code (Opus 5.5), `feat/chain-agnostic-funding` (от `main` @ 73b55dd)

**Что сделано**
- Исследование «корзина без привязки к сети и монете»: 60 живых read-only котировок Relay (USDT/USDC × Ethereum/BNB/Solana,
  $10 и $1000, ничего не подписано), документация Relay, deBridge, CCTP, USDT0. Итог и протокол — `docs/CHAIN_LANES.md`
  (инварианты, поток депозита, проверки перед подписью Relay, доставка на два адреса, фазы 2–6, риски, таблицы стоимостей).
- Фаза 1 (только чтение): `packages/shared/src/lanes.ts` — чистый планировщик (`planLanes`, `previewLanes`, `minTransferUsd`),
  `lane-routes.ts` — модель маршрутов, подогнанная по замерам (фикстура `apps/server/test/fixtures/relay-quotes-2026-12-17.jsonl`);
  `POST /api/crosschain/lanes/preview` (любой ключ), MCP `preview_chain_lanes`, в панели Settings › Cross-chain › «Basket across
  chains» (вес по сетям, депозит, разбивка, что ждёт, таблица «стоимость со временем» по 6 активам; 360 px проверено).
- Проверки: biome ci, tsc — ок; server 2425 + новые lanes 16, mcp 193, web 790, e2e mock+mobile 172/172.

**Что дальше**
- Фаза 2 по `docs/CHAIN_LANES.md`: схема v19 (элементы корзины с `chain`, `strategy_lanes`, `credits.reserved_for_lane`),
  scheduler по «lane view», split в `planDeposit`, редактор корзины со всеми сетями. Затем фаза 3 — адаптер Relay с проверками.
- Codex `-Cyber` ревью не делалось: лимит до 2026-12-19 10:11; изменение только читает и считает, денег не двигает.
- PR в `main` — по решению владельца.

**Открытые вопросы**
- Порог `maxBridgeFeePct` 0.5% задаёт цену мелких депозитов (≈ лимит × доля вне сети депозита); нужен ли отдельный лимит для
  lane-переводов. Ниже ~0.12% USDT из BNB в Solana не переезжает никогда (разница курса USDT/USDC).
- Relay без ключа отдаёт ~3 котировки в минуту: для фазы 3 нужен ключ (бесплатный, по запросу) или редкие котировки.

## 2026-12-17 18:30 — Codex, codex/account-menu-redesign

**Что сделано**
- В Overview стратегии убраны вложенные карточки. Pot, Ready to buy, Assets и Buys выделены в верхней строке. В Assets показаны иконки и тикеры первых трёх активов корзины, остальное отмечено счётчиком. Next buy и Last buys разделены линией, готовность и направление купленных активов собраны в нижней полосе. На узком экране секции стоят друг под другом.
- Прошли сборка, typecheck, Biome и 25 сценариев Playwright. Проверены десктопный обзор, ширина 360 px и тёмная украинская локаль на ширинах от 360 до 1440 px.

**Что дальше**
- Предпросмотр: http://127.0.0.1:5200/strategies. В браузере открыт обзор Weekly rotation from ETH and USDC.

**Открытые вопросы**
- Нет.

## 2026-12-17 18:23 — Codex, codex/account-menu-redesign

**Что сделано**
- Уведомления, баннеры, ошибки форм, пустые состояния и журнал событий оформлены как Inline alerts. Общая строка задаёт иконку 17 px, перенос текста и действий и нейтральный разделитель. Основные кнопки используют primary, второстепенные — текстовый вариант. Всплывающие уведомления сохраняют сворачиваемый стек и теперь показаны справа сверху, чтобы не перекрывать Сохранить.
- Замечания codex review устранены. Прошли сборка, Biome, typecheck, 789 web-тестов и 174 сценария Playwright mock/mobile. В браузере проверены светлая и тёмная темы, ширины от 360 до 1440 px и закрытие всплывающего уведомления.

**Что дальше**
- Предпросмотр на http://127.0.0.1:5200/?mock=live.

**Открытые вопросы**
- Нет.

## 2026-12-17 18:09 — Codex, codex/account-menu-redesign

**Что сделано**
- Блок Technical details в карточке кошелька оформлен по референсу. Источник ключа и путь деривации рядом на широкой карточке, полный адрес с копированием и ссылкой в обозреватель, комиссия и резерв на общей строке. Действие раскрытия ключа ведёт в существующий диалог с паролем.
- Прошли Biome, typecheck и 28 сценариев Playwright mock/mobile. После правки подписи повторно прошли 6 сценариев кошельков. Проверены копирование полного адреса, watch-only, тёмная тема с украинской локалью и ширины 360–1440 px.

**Что дальше**
- Предпросмотр на http://127.0.0.1:5200/wallets. В браузере открыт блок Solana deposits.

**Открытые вопросы**
- Нет.

## 2026-12-17 18:03 — Codex, codex/account-menu-redesign

**Что сделано**
- Избранные сегменты темы и языка отмечены мягкой заливкой. При наведении обводка отсутствует, нижние кнопки сохраняют размеры. Пояснения к действиям доступны скринридеру.
- Прошли Biome, typecheck и 10 сценариев Playwright. В браузере проверены касание на 360 px и наведение на 1440 px.

**Что дальше**
- Предпросмотр доступен на http://127.0.0.1:5200/.

**Открытые вопросы**
- Нет.

## 2026-12-17 17:58 — Codex, codex/account-menu-redesign

**Что сделано**
- Меню аккаунта повторяет компоновку референса. Вверху кошелёк и статусы, в центре сегменты темы и языка, внизу Lock, Sign out и Stop/Resume. Копирование полного адреса доступно с клавиатуры. Аварийная остановка по-прежнему требует подтверждения.
- По итогам codex review выделен активный сегмент, добавлены видимые пояснения для касания и клавиатуры, сохранена обработка выбора Radix при копировании.
- Проверки: сборка и Biome, 789 web-тестов, 24 сценария Playwright mock/mobile и сценарий владельца с локальным сервером. Проверена вёрстка на 360, 768, 1024 и 1440 px, EN и UK, светлая и тёмная темы.

**Что дальше**
- Изменения сохранены в отдельном worktree. Предпросмотр с тестовыми данными: http://127.0.0.1:5200/?mock=live.

**Открытые вопросы**
- Нет.


## 2026-12-17 15:00 — Claude Code (Opus 5.5), стек issue #48 поверх `feat/pricing-policy-ux`

Ветки (каждая — следующая фаза, будущий отдельный PR): `feat/usdc-leg` (фаза 1) → `feat/issuer-alternatives` (2) →
`feat/delivery-venues` (3) → `feat/executable-tradability` (4). Worktree: `../diversify-usdc-leg` (1–3), `../diversify-p4` (4).

**Что сделано**
- Фаза 1 «USDC leg»: `ChainDriver.stockHub` (Solana: USDC при включённом `venues.jupiterOrder`). Покупка акции, которой путь
  через USDC выгоднее на `minAdvantageBps` (или прямой маршрут отклонён проверкой), становится конвертацией: USDT→USDC на кошелёк,
  фактический выход кредитуется в пот под ту же акцию (`credits.converted_from`, уникально, миграция v18), следующий батч
  покупает акцию из USDC одним плечом через все проверки. Две свапа + пересылка в лимите комиссии; статистика и дневные лимиты
  не считают конвертацию; в сверке `convertedIn`. `direct_or_forward`: акцию, которую заполняет только venue, покупают на кошелёк
  и пересылают. Повтор несостоявшейся конвертации решается заново; её отказ держит акцию, а не USDC.
- Фаза 2: `GET /api/baskets/:id/alternatives` (та же акция у других эмитентов на той же сети), отчёт в MCP `analyze_basket`,
  в редакторе корзины кнопки «+ NVDAon · Ondo» в один клик.
- Фаза 3: при отказе закреплённого маршрута venue берётся без маржи (`venueMarginBps: 0`); `direct_or_defer` объясняет акцию,
  которую исполняет только venue (удержание `venue_only` действует только на стратегии без пересылки).
- Фаза 4: tradability для акций — пути из других стейблкоинов напрямую и через хаб (`sizes[].paths`), `venue` в сводке
  доступности, «+ market maker» рядом с тонким пулом в каталоге, `route` токена в readiness, пути в MCP `get_tradability`.
- Проверки на вершине стека: biome ci, tsc — ок; server 2410, mcp 186, web 789, e2e mock+mobile 171/171.

**Что дальше**
- Codex `-Cyber` ревью стека после 2026-12-19 10:11. Ревью Claude по безопасности сделано, находки исправлены.
- Живая проверка фазы 1 на Pi (paper, затем live с владельцем): Vx и IBMx из USDT-пота стратегии NEW, цель ≤1% издержек.
- Не сделано из #48: предупреждение в редакторе корзины о бумаге, которую ни один путь не купит в лимитах (фаза 4 п.4);
  проверка `unitsPerToken` Ondo на Solana (мультипликатор Ondo каталогом не обновляется).

**Открытые вопросы**
- Флаг-выключатель только для USDC-плеча не добавлен (выключается вместе с `venues.jupiterOrder`).

## 2026-12-17 14:55 — Claude Code (Opus 5.5), `feat/pricing-policy-ux` (issue #47, на основе PR #46)

**Что сделано**
- Движок: календарь США перенесён в `shared` с ночной сессией; модель «когда политика покупает» (`policyBuyMode`/`nextPolicyBuy`).
  Ночная котировка xStocks (эмитент торгует 24/5) считается текущей, только если ночью видно её изменение не старше 5 мин.
- Удержания токенов читаются по правилам стратегии (нет цены/закрытая сессия не держат ANY_TIME_DEX; премия — по лимиту
  стратегии, деталь хранится в `asset_status.detail`, миграция v17); смена политики/лимитов снимает старые удержания сразу.
- Мелкие покупки, отказанные из-за фиксированной стоимости маршрута, говорят нужный размер и копятся до него.
- Опциональный guard ANY_TIME_DEX: `stockRules.maxLastClosePremiumPct` (против цены последнего закрытия).
- `Settings.defaultPricingPolicy`; `POST /api/strategies/pricing-policy` (превью/применение, admin); `GET /api/market`;
  `state.stockWaits`; readiness `stockWindow` и `hold`; MCP `get_market_status`, гайд обновлён.
- Панель: «When to buy stocks» отдельной секцией — схема (полоса дня по Нью-Йорку + выходные, «сейчас», время следующей
  покупки) вместо абзацев; премия — шкала с реальной акцией; чип и причина ожидания на карточках/обзоре; Settings → Trading
  (дефолт + применение с превью); статус рынка в шапке.
- Проверки: biome ci, tsc — ок; server 2396, mcp 185, web 789, e2e mock+mobile 169/169. Ревью безопасности Claude: 3 Important
  и 2 Minor исправлены (ночная котировка, дефолт без лимита премии, права на массовое применение, сброс backoff).

**Что дальше**
- Codex `-Cyber` ревью не выполнено: лимит аккаунта до 2026-12-19 10:11 — прогнать `codex-bridge review -Cyber -Base github/main`.
- PR в `main` — по решению владельца (после PR #46). Стек #48 (`feat/usdc-leg` → `feat/issuer-alternatives` →
  `feat/delivery-venues` → `feat/executable-tradability`) лежит поверх этой ветки в worktree `../diversify-usdc-leg` и
  `../diversify-p4`.

**Открытые вопросы**
- Проверить вживую, что котировка xStocks действительно движется ночью (20:00–04:00 NY); иначе ночью работает только DEX-цена.
- MCP-туннель на Pi собран из старого коммита — пересобрать для `ANY_TIME_DEX` и новых полей.

## 2026-12-17 09:40 — Claude Code (Opus 5.5), `feat/ux-ui-redesign` → PR в `main` (по просьбе владельца)

**Что сделано**
- Activity: детали раскрываются под строкой (боковая панель убрана), действия строки перенесены в раскрытую запись.
- Receive: выбор сети — закруглённый сегментный переключатель на всю ширину (размер `xl` 48 px в `SegmentedControl`,
  сегменты тянутся по полосе и не вылезают), больше 4 сетей — выпадающий список; адрес переносится ровными строками.
- Перед слиянием: biome ci, typecheck, build — ок; web 747, mcp 185, server 2368 (+1 skipped); e2e mock+mobile+real 158/158.

**Что дальше**
- Codex `-Cyber` ревью ветки не выполнено (лимит Codex до 2026-12-19): прогнать `codex-bridge review -Cyber` по
  слитому диффу после сброса лимита. Ревью Claude находок Critical/Important не дало.
- Релиз — тегом `v*` по docs/RELEASING.md, слияние в main сам релиз не запускает.

**Открытые вопросы**
- Те же, что в записи ниже (данные, которых нет в API).

## 2026-12-16 23:30 — Claude Code (Opus 5.5), branch `feat/ux-ui-redesign`

**Что сделано**
- UX/UI-редизайн веб-панели по ТЗ `ux_ui_redesign_spec/` 01–11 + доработки владельца, по коммиту на этап:
  01 контролы и размеры, 02 меню аккаунта и `/settings/account`, 08 каркас Settings и Trading, 07 Security,
  09 Notifications/Integrations, 10 Connections/Data sources, 11 Advanced и подтверждения, 06 фильтры токенов и
  System log, 03 Home (Status and numbers, Customize с drag&drop), feedback (компактный `Notice`, меньше текста,
  поля без синего кольца, справка `/help/:topic`, иконка Integrations), 05 кошельки и Send, 04a карточки и окно
  стратегии, 04b редактор корзины и черновики, 04c новый конфигуратор стратегии (по умолчанию «отправлять на адрес»,
  без автоподстановки), D иконки адресов вывода (поле `icon` в адресной книге + `PATCH /api/address-book/:id`, только
  иконка, только владелец), E Activity, F меню аккаунта и экраны входа, G центровка (`PAGE.*` в frame.ts, `PageHead`,
  `ux_ui_redesign_spec/12_LAYOUT_ALIGNMENT.md`), правки по security-ревью (адрес пересылки привязан к сети,
  черновик с другим маршрутом денег только предлагается, проверка картинки иконки на клиенте).
- H: главный блок Home — итог покупок за всё время, спарклайн нарастающего итога, комиссия за покупку в центах с
  микро-столбиками по дням, успешность с тонким кольцом, «N из M» стратегий; разбивки «отправлено / оставлено» нет в API
  (нужно `Analytics.totals.deliveredUsd`).
- Финальные проверки после слияния H: typecheck, biome ci, build — ок; web 747, mcp 185; e2e mock+mobile+real 157/157.
  Server 2367/2368: `executor-guards.test.ts` «a buy planned before midnight…» падал и до редизайна (зависит от времени).

**Что дальше**
- Codex `-Cyber` ревью не выполнено: лимит аккаунта до 2026-12-19. Вместо него два ревью Claude (сервер D и вся
  ветка), находок Critical/Important нет. Прогнать `codex-bridge review -Cyber -Base main` после сброса лимита, до PR.
- PR в `main` — по решению владельца.

**Открытые вопросы**
- Сервер не отдаёт: счётчик подтверждений ожидающего депозита (таймер на Advanced), потраченное за день против
  лимита, итог восстановления бэкапа, фильтр Activity по кошельку. При отключении Telegram-бота сервер стирает
  выбор подписок (`notify/telegram.ts remove()`), ТЗ просит сохранять. `marketData.jupiterTokens` сохраняется,
  но сервером не читается.
- Ссылка EIP-681 с чужим chainId в Send — только предупреждение (раньше не проверялась вовсе); блокировать ли.

## 2026-12-16 — Claude Code (Opus 5.5, профиль claude), branch `docs/handoff-pr42`

**Что сделано**
- Принята задача: реализовать UX/UI-редизайн по ТЗ `ux_ui_redesign_spec/` (00–11) через субагентов по порядку
  01, 02, 08, 07, 09, 10, 11, 06, 03, 05, 04 (двумя этапами). Прочитан только 00_MASTER_PLAN.md, код не менялся.

**Что дальше**
- Создать ветку `feat/ux-ui-redesign`, собрать `ux_ui_redesign_spec/CODEBASE_MAP.md` (Explore), затем этапы по порядку.
  Полный бриф передан профилю claude2 через limit-failover.

**Открытые вопросы**
- Нет: профиль claude исчерпал недельный лимит (97%), работа передана claude2.

## 2026-12-15 11:55 — Claude Code (Opus 5.5), main @ 821c69a (PR #42 merged)

**Что сделано**
- PR #42 (financial UX: hold-to-confirm, депозит и комиссии, overview стратегии) слит в `main` по просьбе владельца.
  Push в `main` запускает только CI; релиз и деплой — по тегу `v*.*.*`, не выполнялись.

**Что дальше**
- Релиз/деплой на homelab — только по решению владельца.

**Открытые вопросы**
- Коды причин в API вместо английских текстов бекенда (см. запись ниже).
- Флаки: `apps/server/test/incident-tech-future-20.test.ts:247` (`nextCheckAt - Date.now() >= 54 мин`) упал на CI main
  на 0,3 с из-за медленного раннера; перезапуск прошёл. Стоит мерить от зафиксированного времени, а не от `Date.now()` после теста.

## 2026-12-15 01:30 — Claude Code (Opus 5.5), branch `feat/financial-ux-refinement`

**Что сделано**
- Перевод: шаги Сумма → Отримувач → Перевірка → Результат (сегментная линия прогресса); крупная сумма, чипы токенов;
  Review+Confirm объединены в финансовое подтверждение (сумма, від, повна адреса з виділеними кінцями, мережа, комісія,
  LIVE/ТЕСТ); Hold to Confirm (1,5 с; Space/Enter утримувати; «Натиснути двічі» для доступності; клік/Enter не надсилає;
  скидання при відпусканні, blur, прихованій сторінці, зміні комісії; кнопка чекає оцінку комісії). Отримувач пропускається,
  якщо вибраний зі збереженої адреси. Результат: Not sent / Sending / Awaiting / Confirmed / Partial / Failed / Unknown;
  повтор тільки коли нічого не пішло з гаманця.
- Депозит: де / що / комісії; NetworkFees (have/need, смужка, нестача, деталі); QR збільшити/завантажити. Розрахунок не змінено.
- Overview: зведення, наступна купівля з іконками («N активів · по X%»), готовність ready/total з рядком на причину,
  доставка рядками; англійські тексти бекенда — лише в «Технічні деталі». Самолітик замінено на грошові іконки.
- Перевірки: typecheck, biome ci, vitest 532, Playwright 74 (mock, mobile, real). Ревю Codex -Cyber (через consult з патчем:
  review не зміг читати файли) і код-ревю: знахідки виправлено. Dev: `?mock=lowgas`.

**Что дальше**
- PR → CI → merge за рішенням власника; деплой на homelab — тільки з власником.

**Открытые вопросы**
- Сирі повідомлення бекенда (`error`, `potReason`, `waitingReason`) досі англійською в «Технічні деталі»: для повної
  локалізації потрібні коди причин у API (бекенд-задача).
- Знімки до/після — у scratchpad сесії (не в репозиторії).

## 2026-12-14 18:50 — Claude Code (Opus 5.5), main @ 2d833d1 (PR #40 merged)

**Что сделано**
- Smart fees: доставка считается как перевод (Solana точно, EVM газ перевода), планировщик и исполнитель считают одинаково;
  неизвестная комиссия больше не нулевая; резервы токенов сохраняются при правке комиссий/доставки (два отпечатка);
  ошибки симуляции свопа (0x1772) разбираются по программе из логов, после попыток откладывается токен, а не стратегия.
- feePolicy individual/portfolio/hybrid; basketMinimum в readiness; /api/whoami и MCP get_permissions; заявки на перевод
  между своими кошельками (агент просит, владелец одобряет в Wallets); docs/FEES.md.
- Проверки: server 2359 (coverage OK), mcp 184, web 517, Playwright 71, CI зелёный. Ревью Codex -Cyber: находки исправлены.

**Что дальше**
- Деплой на homelab — по решению владельца. Отложено: дневной/абсолютный лимит комиссий, выбор маршрута по чистой стоимости
  между площадками, пакетирование транзакций Solana, подсказки по газу в панели.

**Открытые вопросы**
- Равные веса + доставка на HOLD при 1%: $2 на 20 токенов не покупается (1.15% на покупку); нужно 1.2%+ или хранение на кошельке.

## 2026-12-14 23:00 — Claude Code (Opus 5.5), main @ 077ba2d (PR #38 merged)

**Что сделано**
- PR #38 (`feat/setup-wallets-assets`) слит в main на GitHub, CI зелёный (app, docker, e2e).
- После слияния потоков: переключатели площадок (Jupiter orders, Uniswap API) в Settings → Trading; CHANGELOG, UPGRADING
  (миграции v15/v16), чек-лист и OWNER_SETUP обновлены.
- Ревью Codex -Cyber (3 части): исправлено — доставка WETH вместо нативной монеты в Uniswap guard, привязка активов ордера
  Jupiter, минимум конвертации против minOut, гонка режима торговли, лимит комиссий без оценки, падение процесса на
  некорректном Location в загрузчике иконок, ограничение очереди загрузок.

**Что дальше**
- Развёртывание на homelab — только по решению владельца (origin не пушился). После: ввести ключ Jupiter в Connections.
- Живая проверка Jupiter /execute на малой сумме и Uniswap API (нужен ключ) — по решению владельца.
- Панель для подтверждения моста (сейчас только API); источник цен расширенных часов; 0x.

**Открытые вопросы**
- Ключ Jupiter был в чате — рекомендована ротация.
- Вопросы Codex без находок: семантика `expired` в getTxStatus для сожжённого депозита CCTP (сейчас FAILED + восстановление
  вручную), неизменность кошелька после старта операции моста.

## 2026-12-14 21:30 — Claude Code (Opus 5.5), branch `feat/setup-wallets-assets`

**Что сделано**
- Девять параллельных потоков (A1–A9) слиты в `feat/setup-wallets-assets` (head `5ad5ed2`): Connections (ключи и RPC в панели;
  RPC — это `settings.sources.rpc`, применяется сразу; ключи Jupiter и Uniswap — сразу, Pyth/CoinGecko — после перезапуска),
  закрытие пустых токен-аккаунтов Solana (A2), конвертация с отправкой (A3), карточка кошелька и Send в шагах (A4), иконки с
  безопасным загрузчиком (A5, миграция v15), maxAssetsPerBuy "all" / режимы исполнения / логические корзины (A6), кросс-чейн
  планировщик и мосты CCTP, выключено по умолчанию (A7, миграция v16), Jupiter /order и Uniswap Trading API, выключено (A8),
  ценовые политики и фильтры каталога (A9). Плюс `docs/OWNER_SETUP.ru.md`.
- Проверено после последнего слияния: typecheck, `biome ci`, server test:coverage 2330 (пороги OK), mcp 180, web 497,
  Playwright 68/68 (mock, mobile, real).

**Что дальше**
- Codex `-Cyber` ревью диффа `main...feat/setup-wallets-assets` (особенно: A3 исполнитель платит на свои кошельки и проверка премии;
  A7 подпись CCTP и owner-only маршруты; A8 order-guard/uniswap-guard и /execute; A2 close-accounts; A5 safe-fetch; providers).
  Проверить находки, исправить Critical/Important.
- CHANGELOG (проверить, что есть строки A4, A5, A8), UPGRADING (миграции v15/v16, новые настройки venues/crossChain),
  IMPLEMENTATION_CHECKLIST и OWNER_SETUP.ru.md — отметить новое.
- PR на github (`git push github feat/setup-wallets-assets`, НЕ на origin/homelab), дождаться зелёного CI, merge в main (разрешено).
- Итоговый отчёт пользователю на русском со статусами IMPLEMENTED / TESTED / VERIFIED WITH LIVE QUOTES / REQUIRES API KEY / ... .

**Открытые вопросы**
- Ключ Jupiter владелец вводит сам на homelab (Settings › Connections или `DIVERSIFY_JUPITER_API_KEY`); ключ был в чате — советовать ротацию.
- Uniswap-ключа нет: API не вызывался вживую. Jupiter /execute вживую не вызывался. Ни одна пара мостов сегодня не исполнима
  (Solana-нога только план, BSC без USDC CCTP).
- Агент A2 выполнил `taskkill /F /IM python.exe` (3 процесса, вероятно свои).

## 2026-12-14 14:00 — Claude Code (Opus 5.5), branch `fix/strategy-replan`

**Что сделано**
- Перепланирование: планы привязаны к отпечатку конфигурации; устаревшие резервы свободны сразу, неподписанные покупки старых
  планов отменяются; исполнитель не подписывает устаревшее; preview отвечает 200 при ожидании; plan-state/replan (API, MCP, CLI).
- RPC: ошибки SDK по полям (нет «npx decode»), 429 с Retry-After, 403 по методу, приоритеты, здоровье по возможностям; скан Solana
  не застревает на недоступной транзакции; газ: таймаут оценок, 503 вместо нуля.
- Вывод: ошибки RPC до подписи не тратят попытки (ожидание до 6 ч), идемпотентность, группы, фаза и статус средств, повтор только
  неуспешного (владелец, 24 ч), нативная монета последней; журнал с группировкой и категориями.
- Кошельки: основной кошелёк по сетям (только владелец), закрытие с возвратом ровно pot стратегии / отправкой / финальной покупкой,
  новый адрес — с мастер-паролем, остатки кошелька, уведомление о поступлении на закрытый кошелёк.
- Документы: PROVIDER_SETUP.md, IMPLEMENTATION_CHECKLIST.md.

**Что дальше**
- Ревью Codex -Cyber, PR, CI, merge. Затем по последнему ТЗ: бенчмарк покрытия (CLI), исполнение /swap/v2/order (нужна доработка
  swap guard и ключ), Uniswap Trading API (ключ), иконки, реестр активов, кросс-чейн (выключено по умолчанию).

**Открытые вопросы**
- Ключ Jupiter, второй RPC Solana, ключ Uniswap — см. PROVIDER_SETUP.md.
- `pnpm cli replan` на реальной базе — по решению владельца (сначала dry run).

## 2026-12-14 03:30 — Claude Code (Opus 5.5), branch `feat/tradability-lifecycle-venues`

**Что сделано**
- Торгуемость по котировкам в обе стороны на размерах ($1/$10/$100 по умолчанию), статусы TRADABLE … UNKNOWN, стоимость
  круга, отклонение от цены акции; фоновые операции (`/api/operations/:id`). Только чтение, сделок нет.
- Jupiter `/swap/v2/order` (замена Ultra) как источник котировок «только чтение» рядом с исполняемым Metis: ASMLx 1 USDC —
  Metis 76% impact, v2/OKX 2,5%; Ondo (ASMLon) торгуется только через v2/RFQ в часы рынка. Исполнение через v2 не сделано
  (swap guard не проверяет его программы, нужен ключ для /execute).
- `/api/capabilities`, `/api/assets/representations`; docs/PROVIDERS.md (эмитенты и площадки с источниками), docs/AUDIT-2026-12.md
  (16 проблем: статус, причина, исправление).
- Жизненный цикл стратегий (миграция v13): закрытие с отменой неподписанных покупок, pot — освободить на кошелёк или
  перенести в стратегию того же кошелька, архив; DELETE отказывает стратегии с историей. Панель: «Закрыть» вместо
  «Удалить», раздел «Архив». Сверка учитывает переносы и освобождение.
- Readiness сгруппирован по причинам (панель, MCP). MCP: 8 новых инструментов, ошибки с category и nextRetryAt.

**Что дальше**
- Ревью Codex `-Cyber`, PR, CI, merge в main (GitHub). Развёртывание — по UPGRADING.md (Unreleased), только с владельцем.
- Отложено: `maxAssetsPerBuy: "all"`; исполнение через `/swap/v2/order`; UniswapX/0x (ключи).

**Открытые вопросы**
- Нужен ли ключ Jupiter и расширение swap guard для исполнения v2/RFQ (лучшие цены xStocks, Ondo на Solana).
- Ключи Uniswap Trading API / 0x для Ondo на Ethereum/BNB.

## 2026-12-14 00:10 — Claude Code (Opus 5.5), branch `fix/balances-rpc-unified-checks`

**Что сделано**
- Балансы: Solana читает монету и все токен-аккаунты обеих программ (SPL Token, Token-2022) за 3 запроса; ошибка чтения
  отдаёт 503 balances_unavailable вместо пропуска токена (причина «виден только SOL»: параллельные запросы → 429 → тихий пропуск).
- RPC: темп запросов на узел, до 3 раундов с backoff+jitter, -32020 как отказ узла; устаревшая оценка комиссии до 30 мин.
- Единые проверки preview/исполнителя (engine/buy-checks.ts), вердикт на каждой ноге; расходы (комиссии base+priority
  отдельно от возвратной аренды аккаунтов, резерв, нехватка SOL); preflight объясняет размер пакета и сверяет накопители с цепью.
- UPGRADING.md: шаги локального развёртывания (стоп покупок, бэкап, деплой, проверки, сверка, возобновление, откат).
- Codex `-Cyber`: исправлены темп RPC при откате часов и пропуск проверок акций в preview при сбое каталога.

**Что дальше**
- PR в main; развёртывание — агент локального развёртывания по UPGRADING.md (раздел Unreleased).

**Открытые вопросы**
- Ремонт 0,630202 USDT на реальной базе — решение владельца после `reconcile`.

## 2026-12-13 22:30 — Claude Code (Opus 5.5), branch `feat/one-time-runs-funds-policy`

**Что сделано**
- Политика `unavailableFunds` ("keep" по умолчанию): доля недоступного токена остаётся в накопителе за ним
  (`credits.reserved_for`, миграция v12) и тратится на него, когда он снова доступен; "redistribute" — прежнее поведение.
- Заблокированное хранилище: покупки, требующие подписи, не планируются; запланированные ждут без попыток и котировок.
- Разовые запуски: preflight → prepare (план, границы, hash) → confirm (hash, acknowledgeLive для live) → execute (только в
  границах и при неизменном плане) → status/report. MCP: preflight_strategy, prepare_run, confirm_run, execute_run,
  get_run_status; структурированные ошибки MCP (code, retryable, nextAction).
- Цены: liquidity_unknown ≠ мелкий пул; stockRules.closedMarket "wait"/"last_close"; ожидание вокруг корпоративных событий.
- Панель: настройки unavailableFunds и closedMarket (en/uk). Документ: docs/ONE_TIME_RUNS.md.
- Codex `-Cyber`: Critical (план мог измениться между confirm и execute) и Important (режим запуска) исправлены;
  walletTurn в памяти процесса — не применимо (единственный экземпляр закреплён блокировкой каталога данных).

**Что дальше**
- PR в main, CI; мерж и деплой — решение владельца.

**Открытые вопросы**
- Подтверждение live-запуска агентом опирается на acknowledgeLive; нужна ли обязательная сессия владельца для live — решение владельца.

## 2026-12-13 20:45 — Claude Code (Opus 5.5), branch `fix/fund-integrity-retry-storm`

**Что сделано**
- P0: возврат денег накопителя ровно один раз в одной транзакции с финальным статусом (`engine/settlement.ts`), классификация
  ошибок (`engine/failure.ts`), доступность токенов с растущим ожиданием (`engine/asset-health.ts`, таблица `asset_status`,
  миграция v11), детектор retry storm, отчёт сверки, dry-run и ремонт только по подтверждению владельца
  (`engine/reconcile.ts`, `/api/diagnostics/*`, `pnpm cli reconcile|reconcile-repair|backup`).
- P1: Reference Price Service (`tokens/reference-prices.ts`: xStocks nullable, последняя достоверная цена, время котировки/
  получения, сессии, расхождение, точность, Pyth по ключу, circuit breaker), пул RPC Solana со здоровьем узлов (`RpcPool`).
- P2: аренда токен-аккаунтов планируется от SOL кошелька, не от лимита комиссии (`accountSetupCost`, `fitRent`).
- P3: `GET /api/strategies/:id/readiness`, блок «Готовность токенов» в панели, MCP-инструменты диагностики.
- RCA, план развёртывания/отката, сверка: `docs/incidents/2026-12-tech-future-20.md`.

- Codex `-Cyber` (узкий diff денежных путей): 2 Important исправлены (возврат после `expired` только с проверкой владельца,
  очистка секретов в текстах ошибок). PR #33, CI зелёный (app, e2e, docker).

**Что дальше**
- Мерж PR #33 — решение владельца.
- По согласованию владельца: бэкап БД, деплой, сверка реальной БД (`pnpm cli reconcile`), решение о ремонте 0.630202 USDT,
  повторное включение Tech Future 20.

**Открытые вопросы**
- Нужен ли ключ Pyth (`DIVERSIFY_PYTH_API_KEY`), чтобы стоковые ноги с лимитом наценки работали вне ответа xStocks.
- Ремонт реальной БД и включение стратегии — только решение владельца; ничего не применялось.
