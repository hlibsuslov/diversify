# HANDOFF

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
