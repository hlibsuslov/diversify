# HANDOFF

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
