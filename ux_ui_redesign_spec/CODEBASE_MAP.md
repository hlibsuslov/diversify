# CODEBASE_MAP — UX/UI redesign (apps/web)

Root: `C:\Projects\diversify\apps\web\` — all paths below are relative to it. `en:N` = `src/lib/i18n/en.ts` line N (line numbers as of the start of the redesign; they drift as stages edit en.ts — grep the key).
i18n: `t("dotted.key")` / `t.plural("key", n)` via `useT()` from `@/lib/i18n` (src/lib/i18n/provider, core.ts). Keys are nested objects in en.ts; uk.ts is typed against en (same keys, a missing key fails typecheck), so every EN key below also exists in UK. Some keys are built dynamically (e.g. `` t(`home.customize.${place}`) ``), so grep the prefix as well.
Anchors in ALL CAPS (SECURITY, STATISTICS…) are rendered with CSS `uppercase`; the key holds normal case.

## Global

### Router / shell
- src/App.tsx:33-65 — `AppRoutes` (react-router 8, lazy pages inside `<AppShell/>`)
  - `/` HomePage (features/home/home-page.tsx) · `/strategies` strategy-list-page · `/strategies/baskets` baskets-page · `/strategies/tokens` tokens-page
  - `/wallets` wallets-page · `/wallets/destinations` destinations-page · `/wallets/security` wallets/security/security-page
  - `/activity` activity-page (`?log=1` shows system log) · `/settings` general-section (Trading) · `/settings/notifications|integrations|connections|sources|advanced`
  - redirects App.tsx:53-60: /baskets, /tokens, /address-book, /keys, /analytics, /trade, /events→/activity?log=1, *→/
- src/App.tsx:68-88 — gates: useSession → SignInPage (features/auth/sign-in-page.tsx) → VaultGate (features/auth/vault-gate.tsx) → SourcesProvider (features/settings/sources-provider.tsx)
- src/App.tsx:95-109 — providers: QueryClient, I18nProvider, ThemeProvider, TooltipProvider, Toaster (sonner, bottom-right)
- src/components/layout/app-shell.tsx:13-50 — header (h-16, logo / TopTabs / PrivacyToggle + AccountMenu), LIVE red strip (:25), KillBanner (:43), main, BottomTabs (mobile)
- src/components/layout/nav.ts:13-19 — `TABS`: Home `/` (nav.home) · Strategies · Wallets · Activity · Settings; `isTabActive` :21
- src/components/layout/top-nav.tsx — TopTabs (md+), BottomTabs (phones); aria `nav.main`
- src/components/layout/sub-nav.tsx — `SubNav` (secondary tabs, h-10 underline), `Toolbar`, `PageTitle`, `PageHeader` (back link)
- src/features/strategies/strategies-nav.tsx — Strategies / Baskets / Tokens SubNav
- src/features/settings/settings-nav.tsx:17-25 — `SETTINGS_PAGES` (Trading, Notifications, Integrations, Connections, Data sources, Security→/wallets/security `leaves`, Advanced); left list on lg, scrolling tabs on phones
- src/features/settings/settings-section.tsx — SettingsPage :42, SettingsSection :67, SettingsGroup :112, SettingsPanel :118, SettingsRow :126, SettingsNote :169
- src/components/layout/frame.ts — `FRAME` page width container

### Theme / tokens
- src/lib/theme.tsx — ThemeProvider: `light|dark|system`, toggles `.dark` on `<html>` (:43); localStorage `diversify-theme` (:6); index.html inline script migrates `accrue-theme`
- src/index.css:7 — `@custom-variant dark (&:is(.dark *))`; imports tailwindcss, tw-animate-css, shadcn/tailwind.css, Inter Variable, JetBrains Mono Variable
- src/index.css:15-66 `@theme inline` — fonts (sans/heading/mono); colors background/foreground, card, popover, primary, secondary, muted, accent, destructive(+foreground), border, input, ring, **link, success(-soft), warning(-soft), danger(-soft), info(-soft)** (custom), chart-1..5, sidebar-*; radius-sm..4xl derived from `--radius`
- src/index.css:69-112 `:root` (light, oklch, blue hue ~262, `--radius: 0.5rem`) · :114-156 `.dark` · :158+ base layer (body text-sm), reduced-motion block :184, keyframes check-draw :215, ring-in :223
- components.json — local only, git-ignored (`.git/info/exclude`): shadcnblocks registry for `pnpm exec shadcn view @shadcnblocks/<name>`; aliases point at `@/components/shadcn` so nothing overwrites `src/components/ui`

### Control size scale (current, before stage 01)
- src/components/ui/button.tsx:21-30 — default **h-8**, xs h-6, sm h-7, lg **h-9**; icon size-8, icon-xs 6, icon-sm 7, icon-lg 9; radius rounded-lg; variants default/outline/secondary/ghost/destructive/link
- src/components/ui/input.tsx:10 — **h-8**, px-2.5, rounded-lg, text-base (md:text-sm unverified)
- src/components/ui/select.tsx:33 — trigger `data-[size=default]:h-8`, `sm:h-7`; props size `sm|default` (:26)
- src/components/ui/switch.tsx:19-26 — default 32×18.4px (thumb size-4), sm 24×14px (thumb size-3); hit area via `after:-inset-x-3 -inset-y-2`
- src/components/ui/tabs.tsx:18 — list h-8; src/components/ui/toggle.tsx:17-19 — h-8 / sm h-7 / lg h-9; toggle-group.tsx:44; input-group.tsx:17 h-8; textarea.tsx:9 min-h-16; checkbox.tsx:11 size-4
- src/components/ui/dialog.tsx:51 — content rounded-xl p-4 gap-4, close button ghost icon-sm (:59), footer muted strip (:85)
- No h-10 control size exists; h-10 is only used by SubNav links and the logo
- Account-menu segmented controls are hand-rolled h-6 (src/components/layout/account-menu.tsx:63-67), not ToggleGroup

### Base UI inventory (src/components/ui, importer count)
- button(99) skeleton(47) spinner(40) field(36) badge(35) input(27) alert(21) dialog(18) select(17) toggle-group(13) switch(12) input-group(11) tooltip(9) dropdown-menu(7) checkbox(6) tabs(5) card(4) table(4) textarea(4) progress(3) chart/label/slider/toggle/separator(2) alert-dialog/empty/popover/sonner(1); avatar, command, scroll-area unused
- Shared wrappers (src/components/common): modal.tsx:34 `Modal` (Dialog, sizes sm/md/lg/xl = max-w-md/xl/3xl/5xl, fixed header/footer, optional tabs, 14 importers; "never slides in from the side") · confirm-dialog.tsx:32 `ConfirmDialog` · hold-to-confirm.tsx:37 · section.tsx `Surface`:5, `SectionHead`:10 · states.tsx `EmptyState`/`ErrorState`/`LoadingRows` · expandable-details.tsx:9 · hint.tsx `Hint`/`InfoHint` · stat.tsx `Stat`/`StatGrid` · financial-status.tsx:63 · status-badges.tsx (ExecutionStatusBadge, RiskBadge, EventLevelBadge :97, ModeTag :108) · copy-button.tsx · token-picker.tsx (+ -model.ts) · asset-picker.tsx · chain-icon.tsx (ChainIcon/ChainLabel) · token-icon.tsx · mode-indicator.tsx · address*.tsx · sources-gear.tsx · data-pagination.tsx
- No drawer/sheet primitive (no vaul); the mobile token picker "sheet" is styled inside token-picker.tsx (unverified)

### localStorage keys
- `diversify-theme` src/lib/theme.tsx:6 · `diversify-locale` src/lib/i18n/core.ts:70 · `diversify-privacy` src/lib/privacy.ts:9
- `diversify-home-layout`, `diversify-home-watchlist` src/features/home/layout.ts:153-154 · `diversify-failures-seen` src/features/home/attention.ts:4
- `diversify-recent-tokens` src/components/common/token-picker-model.ts:169 (used by asset-picker.tsx:162,219) · `diversify.setup.<flag>` src/features/auth/setup-flag.ts:6
- URL state (not storage): tokens filters src/features/tokens/use-token-filters.ts (q, chain, class, tag, risk, minLiq, minVol, favorite, sort, dir, page, issuer, status, verified, top…); activity src/features/activity/activity-page.tsx:44-49 (log, type, chain, strategy)

### Data layer
- src/lib/api.ts:74 — `api.get/post/put/patch/delete(path)`; src/lib/query-client.ts, src/lib/query-keys.ts
- src/hooks/*.ts — TanStack Query hooks (names per spec below); live SSE `/api/stream` in use-live-stream.ts (`useLiveStream`, `useStreamStatus`)

### Dev mock / running
- `pnpm dev:mock` (apps/web) = `vite --mode mock`; src/main.tsx:9 installs src/dev/mock.ts when `MODE==="mock"` or `VITE_MOCK=1`
- src/dev/mock.ts:3,65-106 — `?mock=` comma flags: signin, setup, vault-new, vault-locked, noseed, unbacked, live, kill, empty, error, bulk, lowgas, tg-active, tg-error, tg-waiting; seed data src/dev/mock-data.ts, activity src/dev/mock-activity.ts (replies delayed 140-360 ms)
- Real backend: `pnpm dev` (proxy `/api` → `DIVERSIFY_API_TARGET`, default 127.0.0.1:8787, vite.config.ts); repo root `pnpm dev` runs server + web
- Screenshots: `node apps/web/scripts/capture-screens.mjs [name …]`, which starts the mock panel itself (1440×900, light and dark)

### Tests
- Unit: `pnpm test` (vitest, node env, `test/**/*.test.ts`, vitest.config.ts) — pure models only, no component tests
- E2E: `pnpm test:e2e` (playwright.config.ts); projects `mock` (e2e/mock, Desktop Chrome, starts `pnpm dev:mock` on a free port), `mobile` (mobile.spec.ts, Pixel 7), `real` (e2e/real, built panel + real server on the simulator chain; global-setup builds once)
- e2e helpers: e2e/support/i18n.ts (`t`, `tPlural`, `tPattern` read the en/uk dictionaries, so tests use keys), app.ts (`openAccountMenu`, `mainNav`, `goTo`), basket.ts, untranslated.ts, setup.ts, wallet.ts, fixtures.ts (console guard)
- Baseline before the redesign (2026-12-16): typecheck ok, biome ci ok, web 532/532, mcp 184/184, server 2358/2359 — `apps/server/test/executor-guards.test.ts` "a buy planned before midnight…" fails (time-of-day dependent, unrelated to UI).

### Anchor wording mismatches (spec text ≠ current EN)
- 04 "Switch baskets every day, week or month." → en:1396 `strategies.settings.rotationHint` "Switches…"
- 04 "Collects deposits and buys up to $25." → not found; closest en:748 `strategies.timing.blurbPot` "Buys once the deposits add up to {amount}."
- 04 "You choose this once here." → en:968 "…once, here."
- 09 "Reports in your own bot. It answers only to you." → en:2654 "…It answers only you."
- 10 "Your own nodes come first. Several per chain…" → en:2421 `settings.connections.rpcDesc` "Your own endpoints come first…"
- 10 "…beside the issuer's." → en:2440 "besides"; "The contract source (EVM chains)." → en:2383 "The contract source on the explorer (EVM chains)."
- 10 "Uniswap Trading API key" + purpose → no web i18n key; label comes from the server: apps/server/src/api/routes-providers.ts:24-29 (EN only, no UK); dev mock has no uniswap item (unverified)

## 01 · Design system & controls
- Scope: every primitive in src/components/ui (sizes above) plus src/components/common/modal.tsx, confirm-dialog.tsx, hold-to-confirm.tsx
- Anchors → key (en) → used at:
  - Single/Multiple/All `wallets.transfer.modeSingle/modeMultiple/modeAll` en:2012-2014 → src/features/wallets/send-assets.tsx:53-55 (ToggleGroup)
  - 25%/50%/75% — no i18n, literal `CHIPS=[25,50,75]` src/features/wallets/send-model.ts:7 → send-assets.tsx:14,210,315
  - Max `wallets.withdraw.max` en:2100 → send-assets.tsx:58; also `strategies.fund.max` en:722 → src/features/strategies/fund-dialog.tsx:153
  - Cancel `common.cancel` en:7 (21 files) · Continue `wallets.transfer.next` en:2010 → withdraw-dialog.tsx:174,414; `common.continue` en:11 · Close `common.close` en:8 · Done `common.done` en:10, `home.customize.done` en:489
  - Save changes `strategies.dialog.saveChanges` en:1130 → src/features/strategies/strategy-dialog.tsx:255 · Save basket `baskets.dialog.save` en:1485 → src/features/baskets/basket-dialog.tsx:314,332,342
  - Reset to default `home.customize.reset` en:487 → src/features/home/customize-dialog.tsx:90,94; `strategies.settings.reset` en:1407 → src/features/strategies/advanced-settings.tsx:106
  - Split equally en:1502 → basket-dialog.tsx:437 · Add alternative en:1505 → basket-dialog.tsx:222 · Name/Chain/Description/Sector en:1487/1489/1492/1490 → basket-dialog.tsx:351/364/390/403
  - Change `settings.connections.change` en:2450 / Set up en:2449 → src/features/settings/connections-panel.tsx:140-141; also `wallets.transfer.fromChange` en:2009, `wallets.security.change`
  - Save username en:2680 → src/features/settings/telegram-card.tsx:202 · Send test message en:2705 → telegram-card.tsx:369, integrations-cards.tsx:69
  - Also spend SOL `strategies.trigger.native` "Also spend {symbol}" en:1008 → src/features/strategies/trigger-assets-field.tsx:28,114,117 (Checkbox)
  - Waiting `financialStatus.waiting` en:91 → src/components/common/financial-status.tsx:38 (also `strategies.card.status.waiting` en:904)
  - Low gas `home.lowGas.title` en:662 → src/features/wallets/gas-line.tsx:35, wallet-card.tsx:154 (Badge danger)
  - Public default / Not set `settings.connections.source.default/none` en:2424 → connections-panel.tsx:149
- Tests: unit test/send-model.test.ts (chips/max), test/weight-math.test.ts; e2e withdraw.spec.ts, basket-weights.spec.ts, connections.spec.ts, mobile.spec.ts; no visual or a11y suites

## 02 · Account menu & navigation
- src/components/layout/account-menu.tsx — `AccountMenu`: DropdownMenu (trigger Button ghost lg :75), header with kind label + address CopyButton (:99), mode pill (:104-108), stream pill (:69,:115), SECURITY group (:120-152), kill switch item (:161), Theme segmented radiogroup (:168), Language (:193), Sign out (:217)
  - dialogs opened: `SignInWalletsDialog` src/features/auth/sign-in-wallets-dialog.tsx (+ sign-in-wallets-panel.tsx), `SeedFlowDialog` src/features/wallets/security/seed-flow-dialog.tsx, kill-switch confirm via `useKillSwitchDialog` src/components/layout/kill-switch.tsx (ConfirmDialog + Field/Input reason; `KillBanner` :86)
- Anchors → key → line:
  - Ethereum wallet `account.evm` en:113 (:40 KIND_LABEL) · Live `mode.liveTag` en:67 (:108) · Synced `account.liveOn` en:119 (:69) · SECURITY `account.security` en:124 (:122, CSS uppercase)
  - Sign-in wallets en:126 / hint en:125 (:144-145) · Lock vault en:127 (:152) · Emergency stop `killSwitch.stopTitle` en:49 (:161; kill-switch.tsx:30,66,70)
  - Theme `theme.title` en:103 (:168) · Language `language.title` en:109 (:193) · EN/UK = `LOCALE_CODE` src/lib/i18n/core.ts:9 (not in en.ts) · Sign out en:129 (:217)
  - Home/Strategies/Wallets/Activity/Settings `nav.*` en:32-36 → nav.ts:14-18; Security (settings) `settings.nav.security` en:2331 → settings-nav.tsx:23
- Other shell parts: privacy-toggle.tsx (Tooltip + Button), mode-badge.tsx, theme-toggle.tsx / language-toggle.tsx (only on auth screens: features/auth/auth-layout.tsx:18-19,37-38)
- Hooks: useSession, useLogout (use-session.ts) · useVault, useVaultLock (use-vault.ts) · useSettings, useSetKillSwitch (use-settings.ts) · useStreamStatus · useTheme · useLocale
- Storage: diversify-theme, diversify-locale, diversify-privacy
- Tests: e2e support/app.ts (`openAccountMenu`, `mainNav`, `goTo`), preferences.spec.ts (theme + privacy survive reload, accrue-* migration), locale.spec.ts (UK, no untranslated keys), kill-switch.spec.ts, mobile.spec.ts (tab bar), real/owner.spec.ts (lock vault, sign out); no unit tests

## 03 · Home (overview + customize)
- src/features/home/home-page.tsx — PageTitle `nav.home` (:39), `CustomizeHome`, `AttentionNotice`, `HeldCallout`, `SetupChecklist`, widgets from `WIDGETS` (widgets.tsx) arranged by `arrange(useHomeLayout())`
- src/features/home/layout.ts — widget ids, sizes (compact/wide), placement, store `diversify-home-layout` :153 + watchlist :154
- src/features/home/customize-dialog.tsx — `Modal size="lg"` (:80), ToggleGroup size sm for Compact/Wide (:127-134), button `home.customize.button` (:229)
- Widgets: home-status.tsx (status + stats), deposit-addresses.tsx, holdings-mix.tsx, strategies-brief.tsx (Switch per strategy), recent-buys.tsx, chain-health.tsx, gas-list.tsx, watchlist.tsx (Modal + Select + TokenPicker), buys-chart.tsx (recharts ChartContainer), strategy-widgets.tsx (pots, next buys; Progress), fee-spend.tsx, top-movers.tsx, widget-parts.tsx (WidgetEmpty etc.), deposit-prompt.tsx, setup-checklist.tsx, attention-notice.tsx
- Anchors → key → line:
  - Customize en:466 → customize-dialog.tsx:229 · Customize Home en:467 → :78 · description en:468 → :79 · On your Home en:469 → :108 · sizeNote en:490 → :110 · Available blocks en:470 → :188
  - Full width/Left column/Right column en:478/476/477 → :124 (dynamic `` home.customize.${place} ``) · Compact/Wide en:474-475 (SIZE_ORDER :23) · Reset to default en:487 → :90,94 · Done en:489 → :96
  - Block names `home.widget.<id>.name` en:495-506 (status, deposits, holdings, strategies en:498, recent, network…) → customize-dialog.tsx:46,199; widgets.tsx:63
  - STATISTICS · LAST 30 DAYS `home.stats.label` en:625 + `home.stats.last30` en:626 → home-status.tsx:79
  - Bought en:627 / "62 buys" volumeHint en:628 → :88-90 · Success rate en:629 / "1 failed" en:630 → :94-96 · Avg network fee en:632 / "{share} of volume" en:633 → :100-102 · Active strategies en:634 / "of {total}" en:635 → :105 · Deposits en:636 / "{count} deposits in 30 days" en:637 → :107-109
  - "Everything runs. 1 strategy is buying." `home.pulse.ok` en:618 → home-status.tsx:44
  - Deposit addresses `home.addresses.title` en:641 → deposit-addresses.tsx:116 · Not used by a strategy en:643 → :63 · Create strategy en:645 → :70,146 · Wallets link `nav.wallets` → :120
  - "BNB Smart Chain deposits" = mock wallet label src/dev/mock-data.ts:949 (data, not i18n)
  - NEW, WEB3 — not found in en/uk/src (probably user wallet labels or badges in the screenshot)
- Hooks: useOverview, useAnalytics, useDeposits, useExecutions, useStrategies, useToggleStrategy, useWallets, useBaskets, useAssetMetaState, useCancelHeld, useReleaseAll, useVault, useAddressBook
- Storage: diversify-home-layout, diversify-home-watchlist, diversify-failures-seen
- Tests: unit test/attention.test.ts; e2e attention.spec.ts, empty-and-error.spec.ts (home.summary/recent/deposit); Customize and stats have no coverage

## 04 · Strategies & baskets
- Page: src/features/strategies/strategy-list-page.tsx — Toolbar + StrategiesNav (:96), `StrategyCard` (:164), `ArchivedStrategies` (:181), `StrategyDialog` (:182), `FundDialog`, `DeleteStrategyDialog`, ConfirmDialog
- Card: strategy-card.tsx (Card) → strategy-card-large.tsx:142 `StrategyCardLarge` (expanded overview, Surface/Progress) + strategy-card-parts.tsx (`CardControls`: DropdownMenu, Switch; next-buy text)
- Strategy window: strategy-dialog.tsx:47 `StrategyDialog` → strategy-shell.tsx `StrategyShell` :29 (radix Dialog + Tabs, Switch in header `StrategyHeader` :73, `SettingsFooter` :144); tabs overview/deposit/settings/performance (strategy-dialog.tsx:263-285)
  - Overview strategy-overview.tsx (+ token-readiness.tsx, holdings-table.tsx, basket-history.tsx, basket-mix.tsx, last-buys.tsx, strategy-preview.tsx, network-fees.tsx) · Deposit deposit-address.tsx (Modal) · Performance strategy-performance.tsx (ToggleGroup range, StatGrid)
  - Settings form: strategy-fields.tsx (name, Input + Switch) · step-source.tsx (wallet Select, share InputGroup + Slider) · trigger-assets-field.tsx (Checkbox, ToggleGroup, TokenPicker) · step-allocation.tsx (ToggleGroup one basket/rotation, Select) · step-speed.tsx (timing + fee presets; speed-presets.ts) · step-destination.tsx (AddressBookSelect) · advanced-settings.tsx (radix Collapsible rows :79, not a dialog) → step-schedule.tsx, step-costs.tsx (Select), step-fields.tsx, strategy-ui.tsx
  - Draft model: strategy-draft.ts, strategy-summary.ts, strategy-words.ts, advanced-summary.ts, overview-model.ts, rotation.ts; no draft persistence/autosave exists (no storage in strategy-draft.ts)
- Other dialogs: fund-dialog.tsx (Modal; Use wallet balance), delete-strategy-dialog.tsx (ConfirmDialog), close-convert.tsx, address-bits.tsx (Modal)
- Baskets: src/features/baskets/baskets-page.tsx (Select sort/filter, ConfirmDialog delete), basket-card.tsx (Card), basket-dialog.tsx:67 `BasketDialog` (Modal :319; Field/Input/InputGroup/Select/DropdownMenu/Badge), weight-bar.tsx, weight-math.ts, add-tokens.ts, basket-effect.tsx, stock-mix-note.tsx
- Anchors → key → line:
  - Buys on each deposit en:893 → strategy-card-parts.tsx:31 · Schedule `strategies.cards.schedule` en:908 → strategy-card-large.tsx:60 · Right after each deposit en:773 → strategy-summary.ts:41, strategy-words.ts:20
  - Network fee en:752 / "Economy · waits if over 1%" `strategies.cards.feeValue` en:909 → strategy-card-large.tsx:62 · Deposit address `strategies.deposit.title` en:993 → strategy-card-large.tsx:94, deposit-address.tsx:126
  - Bought assets en:952 → strategy-card-large.tsx:106, strategy-overview.tsx:211 · "Send to" en:956 (+ HOLD = address-book label, data) · "Paid straight…buys, then sends…" en:975 → strategy-card-large.tsx:120, strategy-overview.tsx:249
  - "100% of USDC + USDT deposits" `strategies.words.shareOfAssets` en:791 · Pot en:877 · Accumulating en:92 → financial-status.tsx:39 · Waiting en:91 · Skipped `status.execution.skipped` en:157 (rendered through ExecutionStatusBadge)
  - Last buys en:911 → last-buys.tsx:72, strategy-overview.tsx:293 · Edit en:896 → strategy-card-large.tsx:184 · Spend pot now en:898 → strategy-card-large.tsx:188, strategy-card-parts.tsx:125, strategy-shell.tsx:98 · Use wallet balance en:899 → strategy-card-parts.tsx:132, strategy-shell.tsx:107
  - Tabs Overview/Deposit/Settings/Performance en:1133/1134/1135/1129 → strategy-shell.tsx:113-122
  - Ready to buy en:1368 → strategy-overview.tsx:69 · Assets en:1369 → :83 · Next batch/Last batch en:884-885 → :95,100 · Next buy en:1372 → :141 · Preview next buy en:1373 → :148 · "20 assets · 5% each" equalSplit en:1375 → :163 · All assets and basket history en:1377 → :194 · Technical details → wallets.card.technical (spec 05)
  - Name help en:1386 → strategy-fields.tsx:55 · Deposits desc en:1387 → step-source.tsx:44 · Wallet en:929 / help en:1390 → step-source.tsx:87 · walletLocked en:931 → :110 · Share of each deposit en:933 → :114,122
  - Other tokens… en:1013 → trigger-assets-field.tsx:101 · Not recommended en:1009 → :117
  - What to buy en:1016 + desc en:1392 → step-allocation.tsx:43 · One basket en:1021 → :66 · oneBasketHint en:1393 · Rotation en:1022 + rotationHint en:1396 → :67 · Basket en:1023 + help en:1395 → :76
  - When to buy en:741, timingDesc en:1399 → step-speed.tsx:36 · On each deposit/Once a day/When the pot fills en:742-744 + blurbs en:746-748 → step-speed.tsx:40-52, speed-presets.ts:56-63
  - feeDesc en:1400 → step-speed.tsx:45 · Economy/Standard/Fast en:753-755 + blurbs en:757-759
  - Advanced settings en:1113 → advanced-settings.tsx:209 · "1 customized" en:1409 → :210 · desc en:1405 → :212 · Each batch/Costs & fees/Price protection/Trading venue en:1117-1120 → :133,141,149,157 · Auto en:839/1055
  - Summaries: Each deposit en:826 · "Catch-up {speed}" en:832 · upToAuto en:835 → advanced-summary.ts:25 · "≤{fee}% fee · {level}" en:837 → :32 · "{slippage}% slippage · ≤{impact}% impact" en:838 → :35 · "You choose this once, here…" en:968 → step-destination.tsx:84 · "Never gets stuck." in en:965 (delivery option help)
  - Close / Save changes → strategy-dialog.tsx:251,255 (inside SettingsFooter)
  - Edit basket en:1473 → basket-dialog.tsx:323 · desc en:1475 → :324 · Weights en:1494 → :426 · "Typed weights are pinned…" en:1496 + editNote en:1495 → :441-442 · Chain/Description/Sector/Split equally/Add alternative/Cancel/Save basket — see 01
  - Not found anywhere: "Моя перша стратегія" (user strategy name), "Solana xStocks | Liquid 12", "Liquid equities / S&P 500", "Solana · 20 × 5% · $2" (basket name/subtitle data)
- Hooks: useStrategies, useArchivedStrategies, useSaveStrategy, useToggleStrategy, useRunNow, useFunding, useFundStrategy, useStrategyPreview, useNextSplit, useStrategyReadiness, useClosePreview, useCloseStrategy, useDeleteStrategy (use-strategies.ts) · useBaskets, useBasketChanges, useSaveBasket, useDeleteBasket · useAnalytics · useExecutions · useWalletGas, useBuyFee, useWallets, useCreateWallet, usePrimaryWallets · useTokensByAddress, useAssetMetaState · useConvertPotPreview · useOverview, useSettings, useVault · useAddressBook
- Storage: diversify-recent-tokens (token picker)
- Tests: unit strategy-draft-policy.test.ts, weight-math.test.ts, add-tokens.test.ts, financial-ux.test.ts (overview-model, network-fees), token-picker.test.ts; e2e basket-strategy, basket-weights, token-picker, fee-policy, pricing-policy, readiness, delete-strategy, convert-send (close), wallet-groups (attach), real/owner.spec.ts

## 05 · Wallets & send flow
- Page src/features/wallets/wallets-page.tsx — TransferRequests (:124), ReceiveCard (:127), SendToCard (:131), CreateWalletDialog (:148), WalletCard groups (:165-201), ContractWalletCard (:208), SecuritySummary (:210); dialogs at :213-218: WithdrawDialog, ConvertDialog, ReclaimDialog, ReceiveDialog, AttachDialog, RevealKeyDialog
- src/features/wallets/wallet-card.tsx — Card, badges (Primary :136, Active :152, Low gas :154), Total available (:92), actions Receive (:260), Send `wallets.transfer.button` en:1963 (:270-273), Manage DropdownMenu (:284), Technical details item (:333); RenameWalletDialog; GasLine (gas-line.tsx); `WalletDetails` (wallet-details.tsx)
- Send flow: withdraw-dialog.tsx (Modal; title :65, From line :141-199, Continue :174,414) → send-stepper.tsx (step x of n) → send-assets.tsx (mode ToggleGroup, InputGroup amounts, chips, fee) → send-recipient.tsx (address Input, Paste, address book, save-as) → send-review.tsx (HoldToConfirm, ModeIndicator, ExpandableDetails) → send-result.tsx; models send-model.ts, wallet-groups.ts, wallet-role.ts; address-scanner.tsx (QR), qr*.ts
- Other dialogs: receive-dialog.tsx, reveal-key-dialog.tsx (Dialog + password), rename-wallet-dialog.tsx, create-wallet-dialog.tsx, create-vault-dialog.tsx, attach-dialog.tsx, convert-dialog.tsx (+ convert-parts.tsx, convert-model.ts), reclaim-dialog.tsx (+ reclaim.ts), add-destination-dialog.tsx; destinations-page.tsx
- Anchors → key → line:
  - Primary en:1850 · Active en:1874 · Low gas en:662 · Total available en:1883 → wallet-card.tsx:92 · Receive en:1887 → :260 · Send en:1963 · Manage en:1890 → :284 · Ethereum = chain name (packages/shared/src/chains.ts:39)
  - Technical details `wallets.card.technical` en:1896 → wallet-card.tsx:333, wallet-details.tsx:69 · Key en:1899 → :74 · Recovery phrase `wallets.card.sourceSeed` en:1860 → :11 · Derivation path en:1900 → :81 · Full address en:1901 → :85 · Network fees en:1902 → :91 · Reveal private key en:1882 → :114
  - "Derived from your recovery phrase at {path}. The phrase alone restores it." en:1864 → wallet-details.tsx:21
  - "Gas:" `wallets.gas.gas` en:2158 + literal ":" → gas-line.tsx:23 · "swaps at economy" runway en:2159 → gas-line.tsx:30
  - "Send from {label}" en:1964 → withdraw-dialog.tsx:65 · Amount `wallets.transfer.stepAmount` en:2051 → send-stepper.tsx:12 · "1 of 4" stepOf en:2053 → send-stepper.tsx:29 · From en:1981 · "{value} available" en:2008 → withdraw-dialog.tsx:163,194
  - Single/Multiple/All en:2012-2014 → send-assets.tsx:53-55 · You send en:2054 → :173 · "Available {amount}" en:2020 → :145,175,262 · "Fee ~{fee} {symbol}" en:2021 → :200,372 · 25/50/75 CHIPS · Max en:2100 → :58 · Enter an amount en:2024 → :33
  - "Address on {chain}" en:1993 → send-recipient.tsx:126 · Paste en:2031 → :134-140 · newAddressNote en:1996 → :157 · Save to the address book as (optional) en:1998 → :162-163
  - "WEB3" — not found (wallet label data); SOL/ETH = token symbols (data)
- Hooks: useWallets, useWalletBalances, useBalancesOf, usePrimaryWallets, useSetPrimaryWallet, useUpdateWallet, useCreateWallet, useWithdraw, useWithdrawEstimates, useTrackedWithdrawals, useWalletGas, useRevealWalletKey, useTokenAccounts, useCloseTokenAccounts, useEmptyUnused (use-wallets.ts) · useAddressBook, useCreateAddress · useConvert* · useStrategies, useSaveStrategy · useSettings · useExecutionAction · useOverview
- Tests: unit send-model.test.ts, convert-model.test.ts, reclaim.test.ts, wallet-role.test.ts, financial-ux.test.ts; e2e withdraw.spec.ts (424 lines), wallet-groups.spec.ts, convert-send.spec.ts, reclaim.spec.ts, transfer-requests.spec.ts, mobile.spec.ts

## 06 · Token filters & system log
- Tokens: src/features/tokens/tokens-page.tsx (TokenFilterBar, TokenTable, CompanyResults, DataPagination, ImportTokenDialog, TokenDialog) · token-filters.tsx (Popover :127, Select, ToggleGroup, Checkbox, InputGroup search, active-filter chips :332) · token-table.tsx (Table, sortable heads) · use-token-filters.ts (URL params) · availability.tsx · token-dialog.tsx, import-token-dialog.tsx
- Anchors → key → line (tokens):
  - Symbol, name or address en:1548 → token-filters.tsx:448 · Filters en:1584 → :129-146,317 · Reset en:1583 → :148 · Favorites only en:1577 → :252 · Contract flags `maxRisk` en:1553 → :256,349
  - Any en:1545 → :233,260,273,282 · No flags/Minor flags at most/All checked tokens en:1554-1556 → :30 · Minimum liquidity en:1557 → :269 · Minimum 24h volume en:1559 → :281
  - ≥ $10K/$100K/$1M/$10M — no key: `LIQUIDITY_STEPS`/`VOLUME_STEPS` token-filters.tsx:25-26 formatted at :274-283 (volume has no $10M step)
  - All tags en:1563 → :301 · tags community/community-assist/defi/equities = token data (`community-assist` not found in repo; unverified)
  - Token/24h/Liquidity `tokens.table.token/change/liquidity` en:1605/1608/1609 → token-table.tsx:112,116,117; company-results.tsx:105-107
- System log: src/features/activity/activity-page.tsx — Toggle `activity.systemLog` en:2737 (:132-134), `?log=1` (:45), PageTitle (:74) · system-log.tsx (ToggleGroup levels :80-87, category Select/Toggle :96, rows :30-55, EventLevelBadge :35, Load older :125)
  - Levels Error/Warn/Info/Debug — hard-coded English labels, not i18n, system-log.tsx:17-22 (by design, comment :16); "All" `tokens.filters.all` en:1544
  - Categories Financial activity/System health/Security/Debug `activity.log.category` en:2848 · Details en:2849 → :55 · log block en:2844-2855
  - INFO/WARN = EventLevelBadge src/components/common/status-badges.tsx:97 · sources auth/telegram/monitor.rpc and messages ("Signed in:", "Polling failed…", "BNB Smart Chain RPC error…") come from server event data, not in web src
- Other activity parts: activity-row.tsx, batch-row.tsx, trace-panel.tsx, execution-*.tsx, source-groups.ts, simulate-deposit-dialog.tsx
- Hooks: useTokens, useInfiniteTokens, useToggleFavorite, useSyncTokens, useImportToken, useRefreshToken, useRepresentations · useEvents (use-events.ts) · useActivityFeed, useExecutionAction, useLookups, useStrategies
- Tests: unit source-groups.test.ts, token-picker.test.ts; e2e catalog-filters.spec.ts (tokens.filters, tokens.company); system log has no e2e
- Spec 06 "Security" anchor = log category (en:2848), not a page

## 07 · Security & vault
- Page src/features/wallets/security/security-page.tsx — PageHeader back→Wallets (:43); rows: Recovery phrase (:51-82), Master password (:86-88), Encrypted backup (:91-98), Vault (:102-112), PasskeysSection
- Dialogs: seed-flow-dialog.tsx:6 `SeedFlowDialog` (Dialog) + seed-flow.tsx:69 (ToggleGroup, Textarea, word check) + word-grid.tsx · password-dialog.tsx:14 `ChangePasswordDialog` · backup-dialogs.tsx:27 `DownloadBackupDialog`, :84 `RestoreBackupDialog` (file name `diversify-vault-backup-<date>.json` :44) · passkeys-section.tsx:14 (Add passkey Dialog) · passkeys.ts (WebAuthn helpers)
- Related: src/features/wallets/security-summary.tsx (card on Wallets, `wallets.summary.title` en:1827 → :18), account menu Lock vault (spec 02), src/features/auth/unlock-vault.tsx, vault-gate.tsx, create-password-form.tsx, password-strength.tsx
- Anchors → key → line:
  - Recovery phrase en:2164 → security-page.tsx:51 · Backed up en:2166 → :56 · "5 wallets from the phrase" derivedWallets en:2168 → :63 · Show phrase en:2173 → :82
  - Master password en:2174 + desc en:2175 → :86 · Change en:2176 → :88 · Encrypted backup en:2177 + desc en:2178 → :91 · Download en:2179 → :94, backup-dialogs.tsx:76 · Restore en:2180 → :98, backup-dialogs.tsx:160
  - Vault en:2181 · Unlocked en:2182 → :103 · lockHint en:2185 → :104 · Lock en:2186 → :103-112 · Lock vault `account.lockVault` en:127 · Security `wallets.security.title` en:2162
  - Passkeys `security.passkeys.title` en:2886 → passkeys-section.tsx:27 · desc en:2887 → :29 · Add passkey en:2889 → :33 · "Added {date}" en:2898 → :65 · "last used {date}" en:2899 → :66 · Remove `removeShort` en:2901 → :71
- Hooks: useVault, useVaultLock, useCreateSeed, useRevealSeed, useConfirmSeedBackup, useChangePassword, useBackupVault, useRestoreVault (use-vault.ts) · usePasskeys, useRegisterPasskey, useRemovePasskey, useUnlockWithPasskey (security/passkeys.ts) · useCreateVault (use-vault-create.ts)
- Storage: diversify.setup.<flag> (features/auth/setup-flag.ts)
- Tests: e2e first-run.spec.ts (+ support/setup.ts seed words), unlock.spec.ts (`?mock=vault-locked`), real/owner.spec.ts (lock); passkeys, backup and password change have no tests; mock flags noseed, unbacked, vault-new, vault-locked

## 08 · Settings architecture & Trading
- Routes App.tsx:46-51; nav settings-nav.tsx:17-25; page scaffold settings-section.tsx (`SettingsPage` title + description)
- Trading page src/features/settings/general-section.tsx:19-29 — TradingModeCard, VenuesCard, CrossChainCard, `SettingsForm part="general"` (limits, gas reserves)
  - trading-mode-card.tsx — LIVE pill `mode.live` en:63 (:28), Trading mode en:2486 (:33), "Strategies spend real funds on-chain." en:2487 (:35), Switch back to paper en:2489 (:38) → ConfirmDialog (`confirmTitle` en:2498); paper→live needs the confirmation phrase (LIVE_CONFIRM_PHRASE, shared)
  - venues-card.tsx — Execution venues en:2504 + desc en:2505 (:34), Jupiter orders en:2506 / help en:2508 (:29), Uniswap Trading API en:2509 / help en:2510 (:30), note en:2511 (:49); Switch + ConfirmDialog
  - cross-chain-card.tsx (Switch, ConfirmDialog) + cross-chain-preview-dialog.tsx
  - settings-form.tsx:89 `SettingsForm` — parts general/advanced; limits section :147; dirty bar :274-293 ("Unsaved changes" `settings.form.unsaved`, Discard, Save); Switch, InputGroup, NumberInput :312, ChainName :302
- Section nav labels: Trading `settings.nav.general` en:2328 · Notifications en:2329 · Integrations en:2330 · Connections `settings.connections.nav` en:2414 · Data sources `settings.sources.nav` (en:~2366, unverified line) · Security en:2331 · Advanced en:2332 · "Mode, spending limits and gas." `settings.pages.general` en:2335
- Save model differs per page (relevant to spec 08's apply model): SettingsForm and SourcesForm use a sticky dirty bar; Trading mode, venues and cross-chain apply immediately after a ConfirmDialog; Telegram saves per action; Connections saves per item (restart notice en:2417)
- Hooks: useSettings, useUpdateSettings, useSetTradingMode, useSetCrossChain, useSetKillSwitch (use-settings.ts) · useCrossChainPreview
- Tests: e2e trading-mode.spec.ts (`?mock=live`), venues.spec.ts, cross-chain.spec.ts; no unit tests

## 09 · Notifications & Integrations
- Notifications page src/features/settings/notifications-section.tsx:8-9 → telegram-card.tsx `TelegramCard`
  - Telegram en:2653 (:50) · desc "Reports in your own bot. It answers only you." en:2654 (:52; spec says "only to you") · Connected `statusActive` en:2668 (:31) · "{bot} is linked to {owner}." en:2694 (:332) · Open chat en:2697 (:343)
  - Owner username en:2679 + usernameHelp en:2674 (:189, also :150) · Save username en:2680 (:202) · Send test message en:2705 (:369) · Re-bind en:2712 (:353,378) · Change bot en:2706 (:382) · Disconnect bot en:2681 (:220, ConfirmDialog)
  - Send me a message when en:2698 (:400) · events Deposits/Batches/Confirmations en:2656-2661 → :21-23 (Switch rows)
- Integrations page src/features/settings/integrations-section.tsx:11-19 — TelegramIntegration + AgentsIntegration (integrations-cards.tsx, built on integration-card.tsx `IntegrationCard`/`BrandTile`/`StatusBadge`), McpSnippet section (:16), ApiKeysCard
  - Integrations desc `settings.pages.integrations` en:2337 · Telegram tagline en:2343 → integrations-cards.tsx:85 · Bot/Bound to/Reports facts en:2346-2350 → :48-53 ("6 of 6 on" `reportsOn`) · Manage en:2358 → :100,175 · Send test message → :69
  - AI agents en:2344 → :156 · tagline en:2345 · API keys `factKeys` / "1 key" keysCount (en:~2351-2352) → :145 · Access → :146 · Last activity → :148 · Admin `settings.keys.scopeAdmin` en:2585 → scope-badge.tsx:9 · "21h ago" = `time.hoursAgo` en:~66 (unverified line)
  - Add to Claude Code `settings.integrations.addToClaude` → :172 and `settings.mcpTitle` en:2477 · Manage keys → :175
  - mcp-snippet.tsx — mcpDesc en:2478 (shown via integrations-section.tsx:16) · "Claude Code, terminal" `settings.mcp.client` en:2480 (:18) · Copy `common.copy` en:17 (:21, CopyTextButton) · `claude mcp add diversify`, DIVERSIFY_URL, DIVERSIFY_API_KEY are literal code text (:9,29-31, not i18n)
  - api-keys-card.tsx — Dialog create key, Table list, ToggleGroup scope, ConfirmDialog delete, McpSnippet
- Hooks: useTelegram, useTelegramBind, useSetupTelegram, useRebindTelegram, usePatchTelegram, useRemoveTelegram, useTestTelegram (use-telegram.ts) · useApiKeys, useCreateApiKey, useDeleteApiKey (use-api-keys.ts)
- Mock: `?mock=tg-active|tg-error|tg-waiting` (default off) src/dev/mock.ts:103
- Tests: none (no e2e or unit covers settings.telegram/integrations/keys/mcp)

## 10 · Connections & Data sources
- Connections src/features/settings/connections-section.tsx:9-10 → connections-panel.tsx `ConnectionsPanel layout="page"` (rows with Badge source, Set up/Change :140-141, inline editor with Input/Textarea, Test, ConfirmDialog clear, restart Alert); model connections-model.ts; provider label map connections-panel.tsx:35-46
  - description en:2415 → connections-section.tsx:9 · ownKeys en:2416 → :88 · RPC endpoints en:2420 + rpcDesc en:2421 → :91 · "{chain} RPC endpoints" en:2426 → :55 · Public default/Not set en:2424 → :149 · Nothing set en:2425 → :154
  - Service keys en:2422 + desc en:2423 → :98 · Jupiter/Pyth/CoinGecko `settings.connections.items.<id>.label|purpose` en:2433-2447 · Uniswap Trading API key → server label only (apps/server/src/api/routes-providers.ts:26-27)
- Data sources src/features/settings/sources-section.tsx:42-48 → sources-form.tsx `SourcesForm` (Select preset, Input template, Switch per checker, Textarea RPC, Test, dirty bar :385-400); context sources-provider.tsx; link builder src/lib/token-check.ts
  - description en:2367 → sources-section.tsx:42 · Block explorers en:2369 + desc en:2370 → sources-form.tsx:192 · "{name} (default)" en:2372 → :208 (Etherscan/BscScan/Solscan names from shared chain metadata, unverified)
  - explorersNote en:2375-2376 ("A custom link needs {}… Use https://… Telegram messages use the same explorers.", unverified tail) → :242 (SettingsNote)
  - Contract checks en:2378 + desc en:2379 → :247 · Explorer page en:2380 / help en:2381 → :97 · Contract code en:2382 / help en:2383 → :98 · GoPlus/TokenSniffer/RugCheck literal names :99-101 with help en:2384-2385
  - Ask AI en:2386 / help en:2387 → :265 · Assistant en:2388 → :271-273 · ChatGPT literal (`AI_BRAND` :104) · Add checker en:2395 → :357 · customHelp ("Use {address}") en:2394 → :348
  - RPC nodes en:2401 / desc en:2402 → :363 · "In use: {host}" en:2405 → :459 · Test en:2406 → :463 · placeholder en:2404 → :469 · rpcNote en:2408 → :376 · "Use https://…" invalid* en:2377,2392,2400
- Hooks: useProviders, useSaveProviders, useTestProvider (use-providers.ts) · useSources, useUpdateSources, useTestRpc, useSettings (use-settings.ts)
- Tests: unit test/connections-model.test.ts; e2e connections.spec.ts (keys, RPC per line, 360 px phone, Ukrainian); Data sources have no tests

## 11 · Advanced & confirmations
- src/features/settings/advanced-section.tsx:16-26 — SettingsPage (Advanced en:2332, "Deposit rules, data sources and test tools." en:2338) → `SettingsForm part="advanced"` + Test tools section with `SimulateDepositDialog` (src/features/activity/simulate-deposit-dialog.tsx:20; Dialog, Select wallet, Input, Alert live/paper)
- settings-form.tsx (advanced part; slice keys maxDepositAgeSec, conf, marketData :78):
  - Deposits en:2632 + desc en:2633 → :215 · Ignore deposits older than en:2636 + help en:2638 → :217 · seconds en:2637 → :127,223
  - Confirmations en:2634 + desc en:2635 → :232-233 · "confirmations" en:2640 → :240,244 (per-chain rows via ChainName; testnet chains hidden unless configured :49)
  - Chain names (Ethereum/BNB Smart Chain/Solana/Sepolia (testnet)/BSC Testnet/Solana Devnet/Simulator) from packages/shared/src/chains.ts:39,54,69,83,98,113,127 — spec says "Sepolia", code says "Sepolia (testnet)"; `dex.simulator` en:461
  - Market data en:2641 + desc en:2642 → :251 · DexScreener literal name :41 + desc en:2643 · Public token lists en:2644/2645 → :42 · Jupiter token list en:2646/2647 → :43 (Switch rows)
  - Save bar: unsaved/discard/save en:2648-2650 → :274-293
- Test tools en:2474 → advanced-section.tsx:23 · "Simulate a deposit" testToolsRow en:2475 + desc en:2476 → :25 · Simulate deposit `activity.sim.trigger` en:2836 / title en:2837 (dialog)
- Hooks: useSettings, useUpdateSettings · useSimulateDeposit (use-activity.ts) · useWallets
- Tests: none for Advanced/confirmations/simulate (`hold.toSimulate` in withdraw/mobile specs is the send-flow paper confirm, not this)
