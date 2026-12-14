# HANDOFF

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
