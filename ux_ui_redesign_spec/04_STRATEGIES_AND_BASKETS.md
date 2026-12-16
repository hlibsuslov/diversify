# 04 · Стратегии, рабочее окно и корзины

## 1. Якоря для поиска в коде (Codebase Search Anchors)

- `NEW` · `Solana · Моя перша стратегія` · `Waiting` · `Buys` · `Stocks` · `Stock` · `Pot` · `Buys on each deposit`
- `When to buy` · `Schedule` · `Right after each deposit` · `Deposits` · `100% of USDC + USDT deposits` · `Network fee` · `Economy · waits if over 1%`
- `Deposit address` · `Bought assets` · `Send to HOLD` · `Paid straight from the swap; buys, then sends where a route can't`
- `Last buys` · `Skipped` · `Edit` · `Spend pot now` · `Use wallet balance` · `Overview` · `Deposit` · `Settings` · `Performance`
- `Ready to buy` · `Assets` · `Accumulating` · `Next batch` · `Last batch` · `Technical details` · `Next buy` · `Preview next buy` · `All assets and basket history`
- `Name` · `Shown in lists and Activity. Leave blank to name it automatically.` · `Deposits` · `Where the money comes from, which tokens pay for buys and how much of it this strategy uses.`
- `Wallet` · `The address this strategy watches for deposits.` · `Share of each deposit` · `USDC` · `USDT` · `Other tokens...` · `Also spend SOL` · `Not recommended: SOL on this wallet pays the network fees.`
- `What to buy` · `One basket, or a rotation that switches baskets over time.` · `One basket` · `Every buy uses the same basket.` · `Rotation` · `Switch baskets every day, week or month.` · `Basket` · `The tokens and weights each batch is split into.`
- `How often the pot is spent.` · `On each deposit` · `Buys right away, as each deposit arrives.` · `Once a day` · `Collects the day's deposits and buys once at 03:00 UTC.` · `When the pot fills` · `Collects deposits and buys up to $25.`
- `How much gas each buy pays to confirm.` · `Economy` · `Standard` · `Normal gas, normal speed.` · `Fast` · `Confirms first. Can cost up to 10× more on Ethereum.`
- `Advanced settings` · `1 customized` · `Fees, price protection, limits and trading rules.` · `Each batch` · `Costs & fees` · `Price protection` · `Trading venue` · `Auto` · `Close` · `Save changes`
- `Edit basket` · `The tokens a strategy buys, with a target weight for each.` · `Chain` · `Description` · `Sector` · `Weights` · `Split equally` · `Add alternative` · `Cancel` · `Save basket`
- `Typed weights are pinned; the rest adjust to 100%. Applies from the next batch. A removed token stays in past results; its unsigned buys go back to the pot.`

Дополнительные строки для поиска по фрагментам

- `A strategy keeps its address once money has passed through it, so its results stay in one place. To use another address, create a new strategy.`
- `You choose this once here. Later buys follow it and never ask again.` · `fee limit. Never gets stuck.` (начало второй фразы обрезано, искать по `Never gets stuck.`)
- `Solana xStocks | Liquid 12` · `Liquid equities / S&P 500` · `Solana · 20 × 5% · $2` · `20 assets · 5% each`
- `Each deposit` · `Catch-up off · as many tokens as the fee limit allows` · `≤1% fee · economy` · `1% slippage · ≤3% impact`

## 2. Текущее состояние (As-Is по скриншотам)

### S10 · развёрнутая карточка

Слева знак Solana, NEW, сеть, имя и Waiting. Вверху справа включённый переключатель и многоточие. Три колонки под разделителем. Левая Buys с Stocks и «Solana · 20 × 5% · $2». Видны NVDAx, METAx, AMZNx, MSFTx, AVGOx, AAPLx, повтор Stock, шесть одинаковых синих полос и 5%, затем +14 more. Доля каждого одинакова, полосы визуально ничего не различают.

По центру Pot $0.15, часы и Buys on each deposit. Синий абзац «Accumulating: $0.15 in the pot, the share of each token is below the smallest buy ($0.11, network fee within 1%); it stays in the pot until the shares are worth a buy». Ниже When to buy с расписанием, депозитами и комиссией. Справа адрес, QR, копирование, 0.0403 SOL ≈ 2,688 swaps, затем назначение HOLD и второй адрес. Много пустоты под боковыми колонками. Внизу Last buys, три визуально сходные записи Vx, «— · 2d ago», Skipped. Под чертой справа Edit и Spend pot now.

### S11–S15 · окно стратегии

Белый диалог почти на всю ширину кадра, внутри узкая относительно объёма данных рабочая область. В шапке сеть, имя, состояние, переключатель и крестик, следующей строкой две денежные операции, затем четыре вкладки. Шапка занимает значительную долю высоты. Справа собственная прокрутка. Settings заканчивается закреплёнными Close и Save changes.

Overview содержит Pot $0.15, Ready to buy 0/20, Assets 20, Buys Right after each deposit. Ниже Accumulating, Next batch Right after each deposit, Last batch 14 Dec, 21:57, 0.152 USDT и раскрытие Technical details. Слева Next buy с Preview next buy ↗, логотипами и +14, «20 assets · 5% each», «Catch-up: off · On target in about 36 more buys ($5.47).» и историей. Справа Last buys. Содержимое Deposit и Performance не показано.

Settings начинается с Name = NEW и Deposits. В Wallet выбрана «Моя перша стратегія». Подпись «A strategy keeps its address once money has passed through it, so its results stay in one place. To use another address, create a new strategy.» Далее доля депозита, выбранные USDC/USDT, выбор других токенов и выключенный Also spend SOL. В What to buy две карточки с пиктограммами, One basket выбран синей рамкой, заливкой и галочкой. Ниже выбор Basket.

В When to buy три варианта, выбран On each deposit. Network fee повторяет структуру, выбран Economy. Видна подпись «You choose this once here. Later buys follow it and never ask again.» Раскрытый Advanced settings содержит Schedule / Each deposit, Each batch / Catch-up off · as many tokens as the fee limit allows, Costs & fees / ≤1% fee · economy, Price protection / 1% slippage · ≤3% impact, Trading venue / Auto. Сводки и подробные настройки могут расходиться визуально. Переход между разделами требует длинной прокрутки.

### S17 · Edit basket

Модальное окно с крестиком и двумя неравными колонками полей. Name «Solana xStocks | Liquid 12», визуально недоступный Chain Solana, однострочное Description обрезано после «Draft: verified xStocks with observed top-pair liquidity >= $10k and $», Sector «Liquid equities / S&P 500». Кадр не показывает отдельную форму создания.

Под Weights справа Split equally, пояснение правил и сегментированная полоса в близких оттенках синего. Легенда в три строки. SPYx 25%, MSFTx 12%, GOOGLx 11%, NVDAx 10%, AMZNx 9%, METAx 6%, AAPLx 6%, AVGOx 6%, INTCx 3%, PLTRx 3%, SPCXx 2.5%, ANTx 1.5%. Сумма транскрибированных значений равна 95%, проверить по исходным данным, не исправлять догадкой. В строках селектор, слайдер, число с %, замок, меню, ниже Stock, тикер и Add alternative. Видны лишь первые позиции. Подвал Cancel / Save basket близок к нижней строке.

## 3. Целевое решение и подробное ТЗ (To-Be)

### Карточка как обзор

За несколько секунд должны читаться состояние, причина ожидания, накопленная сумма, распределение, следующее условие и назначение средств. Отдели «включена» от «выполняет покупку». Сравни компактное распределение по долям и краткое резюме равных долей с раскрытием всех активов. Не кодируй двадцать категорий только цветом. Для Skipped дай понятную причину, если она известна.

Для Pot различай условие запуска и готовность исполнить сделку. Покажи фактическую сумму и число готовых активов. Если движок отдаёт достижимый порог для той же валюты и того же этапа, отобрази прогресс с текстом и остатком. Не дели весь Pot на минимум одной позиции. При переменных комиссиях, отсутствии котировки или неизвестном пороге показывай причину ожидания без фиктивного процента. Отличай прогноз ребалансировки от срока следующей покупки.

### Просторная рабочая область

Увеличь ширину на настольных экранах. Сравни широкий диалог, полноэкранное редактирование и самостоятельный маршрут с возвратом. Сократи постоянную шапку, сохрани контекст стратегии и доступ к сохранению. Для длинной формы организуй навигацию по смысловым группам с индикацией изменённых и ошибочных полей. Не растягивай короткие числа на всю ширину. Сопоставь предварительную сводку с вводом. Раздели действующее состояние, проект изменений и немедленные денежные действия.

Сохрани ограничения смены адреса после движения средств. Для доли депозита показывай единицы и влияние на остаток. Учитывай резерв SOL. Не теряй скрытые значения при переключении режима, не отправляй неактуальные поля. Синхронизируй обычные и расширенные варианты через одну модель. Разъясни расписание и часовой пояс. Не обещай неизменную скорость или стоимость. Параметры комиссий, защиты цены и выбора маршрута должны отражать точную серверную семантику.

### Корзина

Расширь Create и Edit. Дай место длинным названиям и многострочному описанию. Объясни недоступность сети. Увеличь поля и кнопки, стабилизируй колонку процентов и оставь доступ к итогу при прокрутке. Для больших наборов сравни компактную таблицу и список с раскрываемыми альтернативами. Свяжи график, легенду и выбранную строку подсветкой и фокусом. Покажи сумму и остаток до 100% даже при некорректном вводе.

Ввод, слайдер и замок используют единую модель. Сверь точность и метод распределения с движком. Храни доли в поддержанном точном формате. При ручном вводе закрепляется позиция, свободная часть пересчитывается только по действующим правилам. Не меняй закреплённые доли незаметно. Покажи округление и конфликт, если сумма закреплённых превышает 100% или остаток некому назначить. При Split equally объясни влияние на замки до изменения. Не меняй историю удалённого актива.

### Автосохранение до подтверждения

Реализуй для стратегии и корзины независимые черновики по пользователю, окружению, сети, типу сущности и ID. Для новой сущности создай временный ID. Включи версию схемы, ревизию основы, время, редактируемые поля, включая незавершённый ввод, и контекст раздела. Выбери допустимое хранилище после анализа чувствительности. Исключи секреты, подписи и одноразовые разрешения.

Сохраняй с небольшой задержкой после ввода и при уходе из раздела. Не полагайся только на unload. Защити новые изменения от запоздалых ответов. Различай «Сохраняем черновик», «Черновик сохранён», «Не удалось сохранить» и «Изменения применены». При возврате предложи продолжить или удалить черновик. Не перетирай более свежие данные из другой вкладки. При конфликте покажи различия и повторную проверку.

Только явный Save changes или Save basket после валидации и предусмотренного подтверждения изменяет соответствующую рабочую сущность. Проверь влияние общей корзины на другие стратегии. При успехе очищай только подтверждённую версию. При ошибке сохрани работу. Отказ от черновика и закрытие с сохранением должны различаться.

**Границы ответственности**

- [01_DESIGN_SYSTEM_AND_CONTROLS.md](01_DESIGN_SYSTEM_AND_CONTROLS.md) — шкала контролов
- [03_DASHBOARD_HOME.md](03_DASHBOARD_HOME.md) — миниатюра стратегии
- [08_SETTINGS_ARCHITECTURE_AND_TRADING.md](08_SETTINGS_ARCHITECTURE_AND_TRADING.md) — глобальные торговые ограничения

## 4. Связанные модальные окна и сценарии

**Сквозной маршрут.** Открыть Settings, поменять долю, открыть корзину, изменить два веса, уйти в Wallets, вернуться после перезагрузки. Восстановить обе формы, показать различия, сохранить только корзину. Изменения стратегии остаются черновиком. Проверить привязку новой корзины к ещё не подтверждённой стратегии.

**Денежные действия.** Preview next buy явно указывает источник параметров. Spend pot now и Use wallet balance сохраняют существующие проверки и подтверждение. Не применять черновик при запуске, не инициировать перевод или активацию при открытии. Если параметры расходятся, пояснить используемую версию.

**Редактор активов.** Выбор токена той же сети, дубль, отсутствие ликвидности по данным продукта, Add alternative, удаление, один актив, все закреплены, отмена перераспределения. Ошибка должна привести к конкретному полю даже внутри свёрнутой секции.

**Отказы.** При потере сети и переполнении хранилища показать риск потери работы до ухода. При смене аккаунта не раскрывать старый черновик. Для удалённой стратегии запретить автоматическое восстановление в другую сущность.

## 5. Критерии приёмки (Acceptance Criteria)

- [ ] Проверены 0, 1, 12, 20 и максимальное поддерживаемое число активов, длинные названия, дробные доли, десятичная запятая, 99.99%, 100%, 100.01% по правилам точности. Итог графика и payload согласован.
- [ ] Проверены расписание и ротация, ожидание накопления, высокий gas, недоступная цена, пауза, все пропущенные покупки. Нет вымышленного времени до сделки.
- [ ] Уход, обновление, конфликт вкладок, отмена и ошибка подтверждения не теряют данные. До подтверждения нет операций над активной конфигурацией.
- [ ] Последняя строка доступна при открытой клавиатуре. Слайдер имеет точный ввод. Двойное сохранение не дублирует запрос.
- [ ] Проверены светлая и тёмная темы, 360, 768, 1024 и 1440 px, масштаб 200%, EN и UK. У длинных переводов нет потери действий, обрезки существенных значений или наложения панелей.
- [ ] Пройден сценарий с клавиатуры и касанием. Фокус виден, статус понятен без цвета. До и после изменений сопоставлены права, запросы и результат операции на тестовых данных. В снимках, логах и сообщениях нет секретов.
