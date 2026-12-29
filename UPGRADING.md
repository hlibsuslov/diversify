# Upgrading

0.3.0 was tagged but never published: everything meant for it came out as 0.3.1.

## 0.3.x → 0.4.0: the former accrue names are gone

Up to 0.2.x the project was called accrue, and 0.3 still took the former names. 0.4.0 doesn't. If you never used 0.2.x, there is nothing to do.
**Your wallets are not affected**: vaults, passkeys and backups made by any earlier version open as before, and `accrue.sqlite` of 0.2.x is still
renamed to `diversify.sqlite` at the first start.

| Former name | What happens now | What to do |
|---|---|---|
| `ACCRUE_*` environment variables | The engine, its command line, the MCP server and `diversify` stop at the start and name each one with its new name | Rename them to `DIVERSIFY_*`; where both are set, remove the former one |
| the command `accrue-mcp` | It is not installed any more | `diversify-mcp` in the settings of your MCP client |
| the resource `accrue://guide` | Not found | `diversify://guide` |
| the cookie `accrue_session` | Ignored. Browsers that opened 0.3 have the new cookie already | Sign in again when you come straight from 0.2.x |
| the lock file `accrue.lock` | The engine doesn't hold it any more, so it can't stop a 0.2.x engine started later on the same data | Remove the old container or checkout. The update itself still refuses while a 0.2.x engine runs on the data |

Before you update, look for the former names; this prints names, no values:

```sh
grep -oE '^[[:space:]]*(export )?ACCRUE_[A-Z_]+' .env
docker inspect diversify --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -oE '^ACCRUE_[A-Z_]+'
```

Rename them in `.env` with `sed -i.bak 's/ACCRUE_/DIVERSIFY_/g' .env`, and by hand in your own compose files, service files and MCP clients. An
engine that finds one doesn't start and buys nothing until it is renamed: a limit or a network set under a former name must not be skipped unseen.

## 0.3.0-rc.2 → 0.3.1: deleting keeps history

Nothing to do. Database migrations **v33** and **v34** run at the first start (marks for what was deleted, two indexes). A deleted wallet, strategy or basket now
stays in the statistics; to erase them together: Settings › Mode & limits. An older version refuses a v34 database: going back means restoring the copy made
before the update.

## 0.3.0-rc.2 → 0.3.1: apps on the internet

Nothing to do, and nothing is opened. Database migration **v32** adds the column `remote` to `api_keys`; existing keys are not for the internet. An older version
refuses a v32 database: going back means restoring the copy made before the update. To let ChatGPT or Claude in: [docs/HOSTED_APPS.md](docs/HOSTED_APPS.md).
Docker Compose 2.24.4 or newer is needed.

## 0.3.0-rc.2 → 0.3.1: `bin/diversify`, `diversify connect` and `diversify mcp`

Nothing to do. MCP clients set up with `DIVERSIFY_API_KEY`, `diversify-mcp` and the shell function from the old README work as before. Docker Compose
creates one more volume, `diversify-cli`, for the sign-ins of the `diversify` command run in the container. It holds API keys: remove it with
`docker volume rm diversify-cli` when you retire the machine.

Update the server and the command line together: `diversify connect` against an older server says that the server is too old.

## 0.3.0-rc.2 → 0.3.1: bounds of one API key

Database migration **v31** runs at the first start: four empty columns on `api_keys`. Existing keys have no bounds and work as before. To give
several agents a part each, make a key for every one and set its limits in Settings › API keys. An older version refuses a
v31 database, so going back means restoring the copy made before the update. The copy brings back every key as it was then, without limits,
keys revoked since included: after restoring it and before agents reconnect, revoke each key that was given limits or revoked after the update.

## 0.3.0-rc.2 → 0.3.1: one profit everywhere, strict tool arguments

No migration and no configuration change.

- **`GET /api/analytics` counts like the Portfolio page.** `totals.investedUsd`, `currentValueUsd` and `pnlUsd` used to add the money of every
  strategy but the value of only those with a price for every token, so a profit could be far off. With `range=all` they are now exactly the
  portfolio's sums: trades by hand and conversions included, a token without a price at the last one known and named in `totals.stale`.
- Real and test trades are not added up any more, `includePaper=true` included: `totals.mode` and each strategy's `mode` say which are counted
  (real ones once there are any). `totals.feesUsd`, `successRate` and `daily` still count both.
- `investedUsd` of a strategy is what the part still held cost, less gains on what was converted; of a token, only what the part still held
  cost. `pnlPct` is the profit over everything ever paid, as on the Portfolio page. A strategy holding a token that never had a price, or one
  bought at a cost nobody recorded, has `null` for its value and profit.
- A shorter range counts what was bought in it and is still held; a sale is shared between that and what the wallet held from before.
- The MCP tools `get_portfolio` and `get_analytics` follow. `get_portfolio` totals now include trades by hand (`byHand`) and need a server of
  this version or one that has `GET /api/portfolio`.
- **An MCP tool refuses an argument it does not have** (`validation_error`, with the ones it takes) instead of ignoring it. An agent that sent
  extra fields has to stop sending them.

## 0.3.0-rc.2 → 0.3.1: protection modes, books check, full API scope

Database migrations **v23** to **v26** run at the first start (market data, the liquidity queue, sign-in sessions, funding by API keys). They only add;
sessions, API keys and their scopes stay as they were. No configuration change is needed.

- Update when nothing is queued. A live operation queued by an older version has no stored mode, so it is refused with "start it again"
  instead of being signed; its money stays in the pot.
- API keys of any scope, existing ones included, can buy and fund for at most $500 per rolling 24 hours together. Change it in the
  panel beside the send limit.
- The vault is locked after the restart, as always: buys wait until it is unlocked.

## 0.3.0-rc.2 → 0.3.1: fund integrity, one-time runs, buy checks, tradability, strategy lifecycle

Database migrations **v11** to **v16** run at the first start. All only add (v16: table `bridge_ops`, empty until the owner turns on cross-chain; v15: table `token_logos`, filled from the logos already stored, and an index on `tokens.coingecko_id`; v14: `events.count`, `events.last_ts`,
`events.group_key`; earlier: columns `credits.simulated`,
`credits.reserved_for`, `credits.source_batch_id`, `credits.source_strategy_id`, `strategies.lifecycle`,
`strategies.close_plan`, `strategies.closed_at`; tables `asset_status`, `runs`); nothing is dropped or rewritten. Every
existing strategy starts as `open` (active or paused, as before).

What changes for a running installation:

- A batch buy that ends without spending gives its money back to the pot, once. A strategy's share for a token that
  can't be bought stays in the pot for that token (`unavailableFunds: "keep"`, the default for every strategy,
  existing ones included). Set `"redistribute"` to keep the old behaviour.
- A token with no route or no reference price is set aside with a growing wait instead of being retried every few
  minutes.
- Stock buys with a premium limit need a current share price: outside the US session they wait for the open unless
  the strategy sets `stockRules.closedMarket: "last_close"`.
- `GET /api/wallets/:id/balances` answers **503 `balances_unavailable`** when a balance can't be read, instead of
  leaving the token out.
- **Stale plans of existing strategies are freed.** Money an earlier plan kept for a token is spent by the current configuration
  once the strategy's basket changed (data of older versions included, judged by the batch's basket). Check it first with
  `pnpm cli replan` (dry run: what earlier plans left, per strategy); `pnpm cli replan --apply` writes it down (journaled in
  settings as replan:<strategyId>:<time>). Nothing is bought by this: the next batch does, on the schedule.
- Withdrawals no longer fail after five RPC errors before signing: they wait for the network. Failed historical withdrawals are
  never run again by the upgrade; only the owner can retry one, within a day of its request.
- Fees: a forward is priced as a transfer, not a second swap, so some small buys that waited before go through now (never above the
  strategy's `maxFeePct`). Every strategy keeps `feePolicy: individual`; nothing is loosened by the upgrade.
- Money kept for a token stays kept when only fee, priority, slippage or delivery settings change (it used to be freed and spread
  over the basket). Changing the basket or its weights frees it, as before (`pnpm cli replan` previews it).
- Transfer requests and `/api/whoami` add no table (settings keys `transferreq:<id>`); approving one is the owner's only.
- Execution venues are **off**: `settings.venues.jupiterOrder`, `settings.venues.uniswapApi` and `settings.venues.kyberswap` stay disabled
  until the owner turns them on; buys keep the routes they used. KyberSwap's prices are read from the first quote on (no key), as
  read-only quotes beside the on-chain ones.
- Stock rules become a pricing policy (`pricingPolicy`), read from the existing `stockRules`: "market hours" is
  `STRICT_MARKET_HOURS`, "any time" is `TWENTY_FOUR_SEVEN_VERIFIED`. Plans stay valid. A strategy saved with "any time" and no
  premium limit keeps saving unchanged; changing its policy or limit then needs a premium limit.
- Existing strategies read back with execution mode `instant` (what they always did); a new strategy starts `adaptive`.
- Token icons come from `/api/icons/:chain/:address`; the old `/api/tokens/:chain/:address/icon` route is gone (reload an open tab).
  Issuer logos appear after the next token-list sync.
- RPC endpoints and service keys can be entered in Settings › Connections; RPC there is the same list as Settings › Data sources.
- Nothing is moved between chains by the upgrade. The general switch (`settings.crossChain.enabled`) is on unless you turned it off, but a strategy that
  becomes one on several chains starts with its own "Moves between chains" off, and its first live move waits for your approval.
- A strategy's primary wallet is not set by the upgrade: set it in Wallets (a suggestion is shown) before closing with "return".
- Deleting a strategy money went through is refused (`409 has_history`): close it instead (panel: the card menu's
  Close; MCP `close_strategy`). Its pot is released to the wallet or moved to another strategy on the same wallet.
- New read-only endpoints quote tokens (tradability) against Jupiter: they use the same keyless Jupiter limits as buys,
  so a large assessment is spread over time; run it when the engine is idle.

### Steps (Docker Compose, a server or a laptop)

1. **Stop new buys** with the version still running: `pnpm cli kill` (Docker:
   `docker compose exec diversify node apps/server/src/cli.ts kill`) or the emergency stop in the panel. Leave the
   trading mode as it is. Wait until no execution is `signed` or `submitted` (Activity, or MCP `list_executions`).
2. **Back up the database.** Versions before this one have no backup command: stop the engine
   (`docker compose stop diversify`) and copy the data file with its WAL out of the volume, e.g.
   `docker compose cp diversify:/data/diversify.sqlite ./backup/` (and `diversify.sqlite-wal` if it exists).
   From this version on: `node apps/server/src/cli.ts backup /data/<file>` makes a consistent copy while it runs.
   An update that changes the database also copies it first, to `diversify.sqlite.before-v<schema>-<time>` beside it (the last
   three are kept; the Telegram token in it opens only with `telegram.key` from the same directory). To go back to the older version, stop the engine and put that copy in place of `diversify.sqlite` (remove
   `diversify.sqlite-wal` and `-shm`); an older version refuses to start on a newer database. A copy opens with the master password
   of its day: after changing a leaked password, delete the copies made before.
3. **Deploy** the new version the usual way (`git pull`, then `docker compose up -d --build`, or the image tag).
4. **Check the start-up log**: no migration error, the version you deployed.
5. **Check the providers:** `GET /api/diagnostics/providers` (MCP `get_provider_status`): xStocks healthy; Pyth
   "disabled" unless `DIVERSIFY_PYTH_API_KEY` is set; each Solana RPC endpoint healthy or degraded, none open for long.
6. **Check the balances:** `GET /api/wallets/:id/balances` lists every token the wallet holds (on Solana both token
   programs). A 503 means the RPC failed: retry, and add a second RPC endpoint if it keeps failing.
7. **Reconcile:** `pnpm cli reconcile` (or `GET /api/diagnostics/reconciliation?onchain=true`). Every strategy
   `balanced`, no wallet with a `shortfall`. Orphaned money from before (the Tech Future 20 incident: 0.630202 USDT)
   shows in the dry run; return it only after reading it:
   `pnpm cli reconcile-repair <ids from the dry run> "RETURN TO POT"`. Expired swaps are listed apart: verify each
   hash on an explorer first, and only then repair them with `expiredVerified` (API).
8. **Preflight each strategy** (`GET /api/strategies/:id/preflight`, MCP `preflight_strategy`): no blocker, and the
   allocation note says what limits a batch.
9. **Resume:** turn the emergency stop off. Re-enable a strategy only after its preflight and readiness look right.

### Rollback

The previous image runs on the upgraded database: its migrations stop at v10 and it ignores the new columns and tables.
Two things to know: money a buy gave back to a pot stays in it (valid pot money for the old version too), and credits
of simulated test deposits marked `simulated = 1` would read as real money to the old version: check
`SELECT COUNT(*) FROM credits WHERE simulated = 1 AND batch_id IS NULL` first and spend or cancel those test pots.
After a strategy was closed on the new version, the old one shows it as a paused strategy (it doesn't know
`lifecycle`) and would let it be switched on again: don't. Its released pot reads as spent there, a transferred pot as
spendable in the strategy it went to; only the old reconciliation would call those lines unexplained.
To return to the exact earlier state, stop the engine and restore the backup from step 1: the deposit scan picks up
anything that arrived since (its cursors are in the database).

## 0.2.x → 0.3.1

Up to 0.2.x the project was called accrue. From 0.3.0 it is called diversify everywhere: packages, environment
variables, the database file, Docker and MCP. What an existing installation wrote carries over by itself:

- **Your vault is unchanged.** The same master password and passkeys unlock it. Backups made by 0.2 restore in 0.3,
  and backups made by 0.3 restore in 0.2.
- **The database file** `accrue.sqlite` is renamed to `diversify.sqlite` on the first start. The log says
  `Migrated data file accrue.sqlite -> diversify.sqlite`.
- **`ACCRUE_*` variables** work in 0.3.x, with one warning at start-up that lists each old name and its `DIVERSIFY_*` replacement. From 0.4.0
  the engine doesn't start with them.
- **Theme, language and Home layout** carry over. Signed-in sessions do in 0.3.x; when you go straight to 0.4.0, sign in again.
- **MCP:** `accrue-mcp` and the `accrue://guide` resource work in 0.3.x, each with a deprecation warning, and are gone in 0.4.0.

**Docker needs your help with one thing: the data volume.** The new `docker-compose.yml` names the service
`diversify` (it was `accrue`) and the data volume `diversify-data`. The old volume's name was the project folder's
name plus `_accrue-data`, usually `diversify_accrue-data`. If you start the new version without the steps below, two
things go wrong:

- it gets a new, empty volume, and the panel asks you to set a new password, while the keys of your wallets stay in
  the old volume;
- the old `accrue` container keeps running next to it, holding port 8787 and the old database.

Nothing is lost if this happens: stop, don't set a new password, and follow the steps.

### Docker Compose

1. **Stop the old stack while the old version is still checked out, before `git pull`:**

   ```sh
   docker compose --profile on-demand down --remove-orphans
   ```

   Only the old `docker-compose.yml` knows the `accrue` and `accrue-on-demand` containers. Once the new file is in
   place, compose no longer manages them, and the old engine keeps running. `down` does not delete volumes. Never add
   `-v` here.

2. **Find the real name of the old volume:**

   ```sh
   docker volume ls | grep accrue-data
   ```

   Usually it is `diversify_accrue-data`, or `accrue_accrue-data` if you cloned into a folder named `accrue`. Below it
   is called `<old_volume>`.

3. **Bring the data along.** Choose one option.

   **Option A (recommended): copy it into the new volume.** The old volume is mounted read-only and stays as it was,
   so it is also your way back.

   ```sh
   docker volume create diversify-data
   docker run --rm -v <old_volume>:/from:ro -v diversify-data:/to alpine sh -c 'cp -a /from/. /to/'
   ```

   **Option B: keep using the old volume.** Add this line to `.env` (next to `docker-compose.yml`):

   ```sh
   DIVERSIFY_DATA_VOLUME=<old_volume>
   ```

   Compose may warn that the volume "already exists but was not created by Docker Compose". That is expected. The
   database file inside the volume is renamed on the first start (see [Rolling back](#rolling-back-to-02x)).

4. **Rename the variables in `.env` to `DIVERSIFY_*`.** From 0.4.0 the engine doesn't start while an `ACCRUE_*` name is set:

   ```sh
   sed -i.bak 's/ACCRUE_/DIVERSIFY_/g' .env    # keeps the previous file as .env.bak
   ```

   In 0.3.x this step is **required** only if `.env` sets `ACCRUE_HOST`, `ACCRUE_PORT`, `ACCRUE_DATA_DIR` or `ACCRUE_MODE`. The
   compose file sets `DIVERSIFY_HOST`, `DIVERSIFY_PORT`, `DIVERSIFY_DATA_DIR` and, for the on-demand service,
   `DIVERSIFY_MODE` inside the container. If both names are set to different values, the server refuses to start and
   names both (`Conflicting settings: …`). It does not guess which one you meant. `ACCRUE_PORT` also chose the port
   published on the host: the new compose file reads `DIVERSIFY_PORT` for that.

5. **Update and start:**

   ```sh
   git pull
   docker compose up -d --build
   docker compose logs diversify
   ```

   The log shows `Migrated data file accrue.sqlite -> diversify.sqlite`. If it shows
   `No data found in /data. If you are upgrading from accrue 0.2.x with Docker …` instead, stop
   (`docker compose down`), do not set a password in the panel, and go back to step 3.

   If you edited `docker-compose.yml` yourself (secrets, `NODE_OPTIONS`, `mem_limit`), `git pull` stops on your
   changes. Run `git stash` first, pull, then make the same edits in the new file under the new names (see step 7).
   An override file such as `docker-compose.override.yml` avoids this next time.

   To use the published image instead of building, pull it and tag it with the name the compose file uses. Then
   start without `--build`:

   ```sh
   docker pull ghcr.io/hlibsuslov/diversify:0.3.1 && docker tag ghcr.io/hlibsuslov/diversify:0.3.1 diversify:local
   docker compose up -d
   ```

6. **Check, then clean up.** Open the panel and unlock it with your existing password. Check that your wallets show
   the same addresses and that your strategies are there. Only then delete the old volume (option A only: with
   option B it is the volume in use):

   ```sh
   docker volume rm <old_volume>
   ```

7. **Other names that changed:**

   | Before | Now |
   |---|---|
   | service and container `accrue` | `diversify` (`docker compose logs diversify`, `docker logs diversify`) |
   | `accrue-on-demand` | `diversify-on-demand` |
   | image `accrue:local` | `diversify:local` |
   | `ACCRUE_MASTER_PASSWORD_FILE: /run/secrets/master_password` | `DIVERSIFY_MASTER_PASSWORD_FILE: /run/secrets/master_password` |
   | `ACCRUE_EXIT_WHEN_IDLE_SEC`, every other `ACCRUE_*` | `DIVERSIFY_EXIT_WHEN_IDLE_SEC`, `DIVERSIFY_*` |
   | `docker compose exec accrue node apps/server/src/cli.ts …` | `docker compose exec diversify node apps/server/src/cli.ts …` |

   Update scripts, cron jobs and backup commands that use these names.

**Values you set inside the container yourself** (in your own compose file, an override file or `docker run -e`)
keep working under their `ACCRUE_*` names in 0.3.x and have to be renamed for 0.4.0. One exception in 0.3.x: the image now sets `DIVERSIFY_HOST=0.0.0.0` and
`DIVERSIFY_DATA_DIR=/data` itself. The old compose file set the same values under the `ACCRUE_*` names, and equal
values are fine. If you set `ACCRUE_HOST` or `ACCRUE_DATA_DIR` to something else, the server refuses to start. Set
`DIVERSIFY_HOST` or `DIVERSIFY_DATA_DIR` instead.

### Without Docker (Node)

1. Stop the running engine.
2. Update and rebuild the panel:

   ```sh
   git pull
   pnpm install --frozen-lockfile
   pnpm --filter @diversify/web build
   ```

3. Rename the variables in `.env` (required from 0.4.0; the same `sed` as in step 4 above). Also rename them in
   service files (systemd `Environment=`, launchd, a process manager), if you set any there.
4. Start with `pnpm start`. The first start renames `accrue.sqlite` in the data directory (`./data` unless
   `DIVERSIFY_DATA_DIR` says otherwise) and logs `Migrated data file accrue.sqlite -> diversify.sqlite`.
5. Unlock with your existing password and check your wallets.

MCP clients: the command is now `diversify-mcp` and its variables are `DIVERSIFY_URL` and `DIVERSIFY_API_KEY`. The
old names work in 0.3.x only.

### If something goes wrong

- **`No data found in /data …` in the log, or the panel asks you to set a password:** the engine runs on an empty
  volume. Run `docker compose down`, don't set a password, and do step 3.
- **`Both accrue.sqlite … and diversify.sqlite are in …`:** the engine was started once on an empty volume, and the
  old data was copied in afterwards. Nothing was changed. Usually `diversify.sqlite` is the new, empty file: move it
  (and its `-wal` and `-shm` files) out of the directory, then start again.
- **`Another instance (older version) is running …` or `port is already allocated`:** the old container is still
  running. Stop it with the old compose file (`docker compose down --remove-orphans`), or with
  `docker stop accrue && docker rm accrue`.
- **`Former setting names: …`** (0.4.0 and later): an `ACCRUE_*` variable is still set. The message gives its new name. See step 4.
- **`Conflicting settings: …`** (0.3.x): an `ACCRUE_*` and a `DIVERSIFY_*` variable say different things. See step 4.

### Rolling back to 0.2.x

The vault format did not change, so 0.2 can open the data again.

- **Docker, option A:** the old volume is as it was before the upgrade. Changes made under 0.3 are not in it. Stop
  0.3 (`docker compose down --remove-orphans`), `git checkout v0.2.0`, then `docker compose up -d --build`.
- **Docker, option B, and Node:** stop 0.3, then rename `diversify.sqlite` (and `diversify.sqlite-wal` and
  `diversify.sqlite-shm`, if present) back to `accrue.sqlite…` and delete `diversify.lock`. In a volume:

  ```sh
  docker run --rm -v <volume>:/data alpine sh -c \
    'cd /data && for f in diversify.sqlite*; do mv "$f" "accrue${f#diversify}"; done; rm -f diversify.lock'
  ```

  Then check out `v0.2.0` and start it.
