# HANDOFF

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
