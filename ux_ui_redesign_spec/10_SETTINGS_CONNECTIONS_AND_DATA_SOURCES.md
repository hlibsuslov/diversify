# 10 · Connections и Data sources · конфигурации и источники

## 1. Якоря для поиска в коде (Codebase Search Anchors)

- `Connections` · `Your own RPC endpoints and service keys. Everything here is optional: the public defaults work.`
- `These are your own service keys. They stay on this server, are never shared and are never wallet keys.`
- `RPC endpoints` · `Your own nodes come first. Several per chain keep things running when one rate-limits or refuses.`
- `Ethereum RPC endpoints` · `BNB Smart Chain RPC endpoints` · `Solana RPC endpoints` · `Public default` · `Change`
- `Service keys` · `Optional keys for faster quotes and a second price source.` · `Not set` · `Nothing set` · `Set up`
- `Jupiter API key` · `Solana swap quotes and routes. Without a key: one request every 2 s; with the free key: one a second.`
- `Uniswap Trading API key` · `Ethereum and BNB Chain swap quotes from Uniswap's router. Quotes are read-only until the Uniswap venue is turned on in Settings.`
- `Pyth (Hermes) API key` · `A second reference price for tokenized stocks, beside the issuer's.`
- `CoinGecko demo key` · `Market-cap ranking of the trusted crypto universe. The keyless limits are enough for the daily sync.`
- `Data sources` · `Use your own block explorers, contract checkers and RPC nodes instead of ours or a third party's. Everything here is optional.`
- `Block explorers` · `Where address, transaction and token links open. A self-hosted Blockscout or Otterscan works too.`
- `Ethereum` · `BNB Smart Chain` · `Solana` · `Etherscan (default)` · `BscScan (default)` · `Solscan (default)`
- `A custom link needs {} where the transaction hash, address or token goes.` · `Telegram messages use the same explorers.`
- `Contract checks` · `Links to inspect a token before you buy it. Switch off what you don't trust, or add your own.`
- `Explorer page` · `The token on your block explorer.` · `Contract code` · `The contract source (EVM chains).`
- `GoPlus` · `Checks tokens on EVM mainnets.` · `TokenSniffer` · `Checks EVM tokens.` · `RugCheck` · `Checks Solana tokens.`
- `Ask AI` · `Opens an assistant with a ready review prompt: the token's name, symbol and address.` · `Assistant` · `ChatGPT` · `Add checker`
- `Your own checkers: a site that takes a token. Use {address}; {chain} and {chainId} are optional.`
- `RPC nodes` · `Your own nodes come first, ahead of DIVERSIFY_RPC_* and the built-in public endpoints. A change applies to that chain right away.`
- `In use:` · `Test` · `One URL per line, tried in order. Empty = default.`
- `Only the signed-in owner can change this; API keys cannot. A key inside a URL stays on this server and is shown only to you.`

- `Use https://, or http:// for localhost and other local hosts.`
- `Your own checkers: a site that takes a token.` — для поиска также используй фрагмент `Use {address}`.

## 2. Текущее состояние (As-Is по скриншотам)

**S05, S24, S26.** Старая форма RPC nodes. Заголовок со значком сервера и описание приоритетов. Рядом три строки сети с логотипом, используемым доменом, Test и постоянно открытой областью URL с ручкой изменения размера и стрелками прокрутки. Подвал объясняет ограничения владельца. Длинный адрес может содержать ключ. На широком варианте описание слева, на узком над группой.

**S22–S23.** Connections с голубой вилкой, описанием и отдельным сообщением с замком. Вместо textarea представлены строки Public default и Change. Ethereum использует ethereum-rpc.publicnode.com, BNB — bsc-rpc.publicnode.com и bsc-dataseed.bnbchain.org, Solana — solana-rpc.publicnode.com и api.mainnet-beta.solana.com. URL выведены моноширинно в одну строку через точку-разделитель. Это примеры со снимка, не конфигурация для внедрения. В Service keys четыре записи с повтором Not set / Nothing set и Set up справа. Визуально описания тарифов занимают больше места, чем значения. Тарифы, серверные гарантии и ограничения в текстах требуют проверки.

**Data sources.** В Block explorers по одной строке на сеть и селекту справа. Под ними инструкция по шаблону, HTTPS и локальным адресам. Contract checks содержит шесть включённых вариантов с разными иконками, справа тумблеры, ниже выбор ChatGPT. Затем отдельная строка Add checker и RPC nodes. Смешаны переходы, анализ токенов, настройки сети и редактирование чувствительных данных.

## 3. Целевое решение и подробное ТЗ (To-Be)

### Владение и модель

Проверь, что две реализации RPC пишут в один ресурс. При совпадении сохрани один редактор в Connections, в Data sources оставь краткую ссылку с контекстом сети. Если уровни различаются, явно покажи источник и порядок переопределения. Не ломай приоритет пользовательского списка, переменных окружения и публичных значений. Различай заданный узел, фактически используемый и последний успешно проверенный.

### Управление через диалог

Сверни конфигурацию сети до имени, значка, источника, безопасной идентификации узла, количества резервных адресов и доступного действия. Change открывает редактор нужной сети со списком, добавлением, проверкой, сменой порядка, удалением и возвратом к стандарту. Сохрани вставку нескольких строк там, где она полезна. Не раскрывай сохранённую тайну для перестановки строк. Используй безопасный идентификатор записи. Удаление последнего значения требует понятного результата.

Валидация учитывает допустимую схему, политику локальных узлов, повтор, совместимость сети и ограничения сервера. Проверку выполняй разрешённым механизмом. Результат относится только к проверенной версии адреса. Отдельно показывай тайм-аут, ошибку авторизации, несоответствие сети, отсутствие проверки. Тест не меняет порядок и не применяет ввод. Явное сохранение должно объяснять немедленное действие на эту сеть.

### Сервисные ключи

Для Jupiter, Uniswap, Pyth, CoinGecko показывай назначение, статус настройки, безопасный ID или маску, доступные операции. Устрани дублирование пустого состояния. Значение введено и подключение проверено — разные факты. Добавление или замена через диалог с пустым секретным полем. Не отправляй маску как новый ключ. Различай «оставить», «заменить», «удалить». При отмене очищай временный ввод. Поясни последствия удаления и зависимость торговой площадки.

Проверь контракт API, исключи раскрытие URL с credentials, секретами в пути, параметрах или поддомене. Если безопасная часть неизвестна, используй имя провайдера и ID. Не помещай токены в ошибки, обычные черновики и аналитику. Не смешивай сервисный ключ, ключ кошелька и выданный агенту доступ. Не обещай «никогда не передаётся» без проверки реальной передачи провайдеру.

### Источники

Для обозревателей покажи сеть, выбранный сервис, стандартный или собственный шаблон и область действия, включая Telegram. Проверь подстановку {} на безличном примере. Соблюдай правила HTTPS и допустимых локальных исключений. Для пользовательских проверок отличай обязательный {address} и поддержанные {chain}, {chainId}. Проверь кодирование, неподдерживаемые маркеры и недопустимые схемы. Не смешивай два формата шаблонов.

Группируй проверки по назначению и совместимым сетям. Включённая ссылка не гарантирует безопасность актива. Для Ask AI ясно сообщай какие публичные поля подготавливаются и куда пользователь перейдёт. Не передавай приватные сведения. Показывай выбор помощника в связи с настройкой. Согласуй размещение Market data с Advanced.

**Границы ответственности**

- [08_SETTINGS_ARCHITECTURE_AND_TRADING.md](08_SETTINGS_ARCHITECTURE_AND_TRADING.md) — связь с Trading
- [09_SETTINGS_NOTIFICATIONS_AND_INTEGRATIONS.md](09_SETTINGS_NOTIFICATIONS_AND_INTEGRATIONS.md) — входящий доступ агентов
- [11_SETTINGS_ADVANCED_AND_CONFIRMATIONS.md](11_SETTINGS_ADVANCED_AND_CONFIRMATIONS.md) — место источников рынка

## 4. Связанные модальные окна и сценарии

**Конфигурация.** Открыть сеть с двумя узлами, добавить адрес, проверить, поменять приоритет, отменить. При повторном открытии прежний порядок. Сохранить после повторной проверки, перечитать источник и действующий узел. При падении первого не показывать его активным без подтверждения.

**Ключ.** Владелец и пользователь без права изменения получают соответствующие действия. При замене недоступного ключа оставь прежнюю настройку до успешного ответа. Отзыв прав в процессе закрывает чувствительную форму. Удаление объясняет переход к стандарту только если он реально поддерживается.

**Обозреватель и проверка.** Добавление, редактирование, предпросмотр ссылки, отмена, отключение, удаление. Проверить длинный URL, переносы строк, выбор сети и невозможность подмены сырых параметров. Для внешнего перехода показывать назначение.

## 5. Критерии приёмки (Acceptance Criteria)

- [ ] У одной сети один источник истины. Приоритет сохранён после перезагрузки. Пустой список восстанавливает предусмотренный источник.
- [ ] Проверены длинные строки, одинаковые домены с разными секретами, ложный успех устаревшего теста и недоступный резервный узел.
- [ ] Ни один токен не появился в DOM обзора, тексте ошибки, снимке, логах, обычном хранилище форм или скопированном примере.
- [ ] Стандартный, пользовательский и ошибочный шаблоны проверены для трёх сетей. Включение ключа не включает площадку автоматически.
- [ ] Проверены светлая и тёмная темы, 360, 768, 1024 и 1440 px, масштаб 200%, EN и UK. У длинных переводов нет потери действий, обрезки существенных значений или наложения панелей.
- [ ] Пройден сценарий с клавиатуры и касанием. Фокус виден, статус понятен без цвета. До и после изменений сопоставлены права, запросы и результат операции на тестовых данных. В снимках, логах и сообщениях нет секретов.
