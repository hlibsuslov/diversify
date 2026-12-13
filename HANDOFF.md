# HANDOFF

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
