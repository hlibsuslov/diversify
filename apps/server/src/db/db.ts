import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { copyBeforeUpdate, DataDirError, dropOldCopies } from "./data-files.ts";
import { syncLeases } from "./lease-store.ts";

export type Db = DatabaseSync;

/**
 * Amounts are TEXT (decimal base units) because they exceed 2^53. USD values are REAL: they are for
 * limits and reporting only, never for building transactions.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE wallets (
    id TEXT PRIMARY KEY,
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    label TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('deposit','vault')),
    secret BLOB,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE (chain, address)
  );

  CREATE TABLE tokens (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL,
    decimals INTEGER NOT NULL,
    logo_url TEXT,
    sources TEXT NOT NULL DEFAULT '[]',
    verified INTEGER NOT NULL DEFAULT 0,
    favorite INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '[]',
    market TEXT,
    risk TEXT,
    liquidity_usd REAL,
    volume24h_usd REAL,
    market_cap_usd REAL,
    change24h REAL,
    risk_level TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chain, address)
  );
  CREATE INDEX tokens_symbol ON tokens (symbol COLLATE NOCASE);
  CREATE INDEX tokens_liquidity ON tokens (chain, liquidity_usd DESC);

  CREATE TABLE strategies (
    id TEXT PRIMARY KEY,
    wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    chain TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    config TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE cursors (
    wallet_id TEXT PRIMARY KEY REFERENCES wallets(id) ON DELETE CASCADE,
    cursor TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE deposits (
    id TEXT PRIMARY KEY,
    chain TEXT NOT NULL,
    wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    tx_hash TEXT NOT NULL,
    log_index INTEGER NOT NULL,
    asset TEXT NOT NULL,
    amount TEXT NOT NULL,
    from_address TEXT,
    block_number TEXT NOT NULL,
    block_time INTEGER,
    status TEXT NOT NULL,
    note TEXT,
    usd_value REAL,
    simulated INTEGER NOT NULL DEFAULT 0,
    detected_at TEXT NOT NULL,
    UNIQUE (chain, wallet_id, tx_hash, log_index)
  );
  CREATE INDEX deposits_detected ON deposits (detected_at DESC);

  CREATE TABLE executions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    chain TEXT NOT NULL,
    wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    deposit_id TEXT REFERENCES deposits(id) ON DELETE SET NULL,
    strategy_id TEXT REFERENCES strategies(id) ON DELETE SET NULL,
    parent_id TEXT REFERENCES executions(id) ON DELETE SET NULL,
    asset_in TEXT NOT NULL,
    asset_out TEXT,
    amount_in TEXT NOT NULL,
    expected_out TEXT,
    min_out TEXT,
    actual_out TEXT,
    to_address TEXT,
    dex TEXT,
    route TEXT,
    price_impact_bps INTEGER,
    usd_value REAL,
    params TEXT,
    quote TEXT,
    txs TEXT NOT NULL DEFAULT '[]',
    tx_hash TEXT,
    fee_native TEXT,
    fee_usd REAL,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- One buy per (deposit, strategy) and one forward per buy: the core double-processing guard.
  CREATE UNIQUE INDEX executions_deposit_strategy ON executions (deposit_id, strategy_id, kind) WHERE deposit_id IS NOT NULL;
  CREATE UNIQUE INDEX executions_parent_kind ON executions (parent_id, kind) WHERE parent_id IS NOT NULL;
  CREATE INDEX executions_status ON executions (status, next_attempt_at);
  CREATE INDEX executions_created ON executions (created_at DESC);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    level TEXT NOT NULL,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    data TEXT
  );

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    address TEXT NOT NULL,
    kind TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    scope TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );
  `,
  // v2: recovery-phrase wallets, baskets, pots and batches.
  `
  ALTER TABLE wallets ADD COLUMN key_source TEXT NOT NULL DEFAULT 'standalone';
  ALTER TABLE wallets ADD COLUMN derivation_path TEXT;
  ALTER TABLE wallets ADD COLUMN hd_index INTEGER;
  UPDATE wallets SET key_source = 'watch' WHERE secret IS NULL;
  CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL;

  CREATE TABLE baskets (
    id TEXT PRIMARY KEY,
    chain TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- A strategy's pot: its share of each deposit, waiting to be spent by a batch.
  -- UNIQUE (deposit_id, strategy_id) is the double-processing guard for deposits.
  CREATE TABLE credits (
    id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    deposit_id TEXT REFERENCES deposits(id) ON DELETE SET NULL,
    source_execution_id TEXT,
    asset TEXT NOT NULL,
    amount TEXT NOT NULL,
    note TEXT,
    batch_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id) WHERE deposit_id IS NOT NULL;
  CREATE UNIQUE INDEX credits_returned ON credits (source_execution_id) WHERE source_execution_id IS NOT NULL;
  CREATE INDEX credits_open ON credits (strategy_id) WHERE batch_id IS NULL;

  CREATE TABLE batches (
    id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    basket_id TEXT,
    total_usd REAL,
    plan TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX batches_strategy ON batches (strategy_id, created_at DESC);

  ALTER TABLE executions ADD COLUMN batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL;
  CREATE UNIQUE INDEX executions_batch_leg ON executions (batch_id, asset_in, asset_out, kind) WHERE batch_id IS NOT NULL;
  `,
  // v3: tokenized stocks.
  `
  ALTER TABLE tokens ADD COLUMN asset_class TEXT NOT NULL DEFAULT 'crypto';
  ALTER TABLE tokens ADD COLUMN stock TEXT;
  CREATE INDEX tokens_class ON tokens (asset_class, chain);
  `,
  // v4: non-custodial vault wallets ({ owner, operator, salt, deployed }).
  `
  ALTER TABLE wallets ADD COLUMN vault TEXT;
  `,
  // v5: CoinGecko market-cap rank of the token's canonical contract (null = not ranked).
  `
  ALTER TABLE tokens ADD COLUMN mcap_rank INTEGER;
  ALTER TABLE tokens ADD COLUMN coingecko_id TEXT;
  CREATE INDEX tokens_rank ON tokens (mcap_rank) WHERE mcap_rank IS NOT NULL;
  `,
  // v6: indexes for the queries the engine and the panel repeat (found with EXPLAIN QUERY PLAN on a 3-year history, see
  // docs/PERFORMANCE.md). Partial indexes stay small: they only hold the rows those queries read. No ANALYZE on purpose:
  // columns like executions.status are extremely skewed (nearly every row is 'confirmed', the few open ones are what the
  // engine polls for), and statistics make the planner treat the status index as useless and scan the whole table.
  `
  -- a strategy's trades, newest first (trade list, daily spend, counts)
  CREATE INDEX executions_strategy ON executions (strategy_id, created_at DESC) WHERE strategy_id IS NOT NULL;
  -- the activity feed's loose entries: manual trades, withdrawals, forwards (batch buys are listed through their batch)
  CREATE INDEX executions_unbatched ON executions (created_at DESC) WHERE batch_id IS NULL;
  -- the feed's per-kind views (forwards, withdrawals) and the buys-per-day sums
  CREATE INDEX executions_kind ON executions (kind, created_at DESC);
  -- what a strategy has bought per token (drift rebalancing): covering, so no trade row is read
  CREATE INDEX executions_acquired ON executions (strategy_id, asset_out, actual_out, usd_value)
    WHERE kind = 'auto_buy' AND status = 'confirmed' AND asset_out IS NOT NULL;
  -- stablecoin conversions of a "keep in stablecoins" share (rare, so tiny)
  CREATE INDEX executions_cash ON executions (strategy_id)
    WHERE kind = 'auto_buy' AND status = 'confirmed' AND json_extract(params, '$.cash') = 1;
  CREATE INDEX credits_batch ON credits (batch_id) WHERE batch_id IS NOT NULL;
  CREATE INDEX deposits_wallet ON deposits (wallet_id, detected_at DESC);
  CREATE INDEX events_level ON events (level, id);
  CREATE INDEX events_type ON events (type, id);
  `,
  // v7: basket history. Every saved edit of a basket's tokens or weights is kept (what it held before, what it holds now), so a
  // strategy's story can be told later. Statistics never read this table: they come from the executions.
  `
  CREATE TABLE basket_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    basket_id TEXT NOT NULL REFERENCES baskets(id) ON DELETE CASCADE,
    chain TEXT NOT NULL,
    at TEXT NOT NULL,
    items_before TEXT NOT NULL,
    items_after TEXT NOT NULL
  );
  CREATE INDEX basket_revisions_basket ON basket_revisions (basket_id, id DESC);
  `,
  // v8: direct delivery. executions.delivery is how a buy's output actually reached its recipient (direct | forward | none),
  // written together with the quote before anything is signed. NULL = an execution from before this existed: it follows the old
  // rule (a forward after the buy when to_address is set, nothing otherwise). The tx_hash index lets the monitor tell our own
  // deliveries from third-party deposits without scanning the table.
  `
  ALTER TABLE executions ADD COLUMN delivery TEXT;
  CREATE INDEX executions_tx_hash ON executions (tx_hash) WHERE tx_hash IS NOT NULL;
  `,
  // v9: buys planned now that may not run before a later time (a stock leg planned while the US market is closed). The daily caps
  // count such a buy on the UTC day of not_before (ISO, like created_at), the day it can spend, not the day it was planned. NULL =
  // may run at once, counted on created_at. The partial index holds only those buys, for the daily-cap sums.
  `
  ALTER TABLE executions ADD COLUMN not_before TEXT;
  CREATE INDEX executions_not_before ON executions (not_before) WHERE not_before IS NOT NULL;
  `,
  // v10: catch-up speed. Strategies keep the split they had: rebalance "weights" is catch-up 0, "drift" (also the old default,
  // so a config without the field) is 10000, every batch to the tokens under target. New strategies start at 0.
  `
  UPDATE strategies
  SET config = json_set(config, '$.catchUpBps', CASE WHEN json_extract(config, '$.rebalance') = 'weights' THEN 0 ELSE 10000 END)
  WHERE json_type(config, '$.catchUpBps') IS NULL;
  `,
  // v11: fund integrity and per-asset availability.
  // credits.simulated: money that only exists in a test stays test money when a buy gives it back to the pot. Before this, a
  // returned credit had no deposit and read as real money. Existing rows are marked from their deposit or from the buy that
  // returned them (additive: older code ignores the column).
  // asset_status: whether a token can be bought on a chain right now, why not, and when to look again (see engine/asset-health.ts).
  `
  ALTER TABLE credits ADD COLUMN simulated INTEGER NOT NULL DEFAULT 0;
  UPDATE credits SET simulated = 1 WHERE deposit_id IN (SELECT id FROM deposits WHERE simulated = 1);
  UPDATE credits SET simulated = 1
    WHERE source_execution_id IN (SELECT id FROM executions WHERE json_extract(params, '$.simulated') = 1);

  CREATE TABLE asset_status (
    chain TEXT NOT NULL,
    asset TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('available', 'unavailable')),
    reason_code TEXT,
    reason TEXT,
    error_class TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    last_failure_at TEXT,
    last_success_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (chain, asset)
  );
  `,
  // v12: money kept for a token, and one-time runs.
  // credits.reserved_for: a token this money waits for (strategy policy unavailableFunds "keep"): only a leg of that token spends it.
  // credits.source_batch_id: the batch that left this money in the pot for a token it couldn't buy (internal: not a deposit).
  // runs: a one-time run of a strategy's basket: planned with bounds, confirmed once, executed as one batch.
  `
  ALTER TABLE credits ADD COLUMN reserved_for TEXT;
  ALTER TABLE credits ADD COLUMN source_batch_id TEXT;
  CREATE INDEX credits_reserved ON credits (strategy_id, reserved_for) WHERE batch_id IS NULL AND reserved_for IS NOT NULL;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('planned', 'confirmed', 'executing', 'done', 'expired', 'superseded')),
    plan TEXT NOT NULL,
    plan_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    confirmed_by TEXT,
    batch_id TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX runs_strategy ON runs (strategy_id, created_at DESC);
  `,
  // v13: strategy lifecycle. A closed strategy is kept (its credits, batches and trades are its history), never deleted.
  // strategies.lifecycle: open (on or off), closing (closed, buys already sent still settling), archived (read-only).
  // strategies.close_plan: what the owner chose for the pot (release to the wallet, or transfer to a strategy on the same wallet);
  // applied at close and again to money that settling buys give back.
  // credits.source_strategy_id: money moved in from a closed strategy (internal: not a deposit).
  `
  ALTER TABLE strategies ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'open' CHECK (lifecycle IN ('open', 'closing', 'archived'));
  ALTER TABLE strategies ADD COLUMN close_plan TEXT;
  ALTER TABLE strategies ADD COLUMN closed_at TEXT;
  ALTER TABLE credits ADD COLUMN source_strategy_id TEXT;
  `,
  // v14: repeated system events are one row (count, last time), grouped by a key; financial events are never grouped.
  `
  ALTER TABLE events ADD COLUMN count INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE events ADD COLUMN last_ts TEXT;
  ALTER TABLE events ADD COLUMN group_key TEXT;
  CREATE INDEX events_group ON events (group_key, id) WHERE group_key IS NOT NULL;
  `,
  // v15: where each token's logo comes from. tokens.logo_url keeps the first URL any list gave and forgets which list that was, but
  // the icon resolver tries the issuer's logo before a catalog's before CoinGecko's, so it needs every source's URL. Logos already
  // stored are attributed to the first source that listed the token (the one the first-wins rule kept, give or take a list that
  // had no logo). The CoinGecko id index serves "the same asset on another chain" (a bridged token shares its logo).
  `
  CREATE TABLE token_logos (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    source TEXT NOT NULL,
    url TEXT NOT NULL,
    PRIMARY KEY (chain, address, source)
  ) WITHOUT ROWID;
  INSERT INTO token_logos (chain, address, source, url)
    SELECT chain, address, COALESCE(json_extract(sources, '$[0]'), 'unknown'), logo_url FROM tokens WHERE logo_url IS NOT NULL;
  CREATE INDEX tokens_coingecko ON tokens (coingecko_id) WHERE coingecko_id IS NOT NULL;
  `,
  // v16: bridge operations (cross-chain USDC through CCTP). One row is one transfer from burn to delivery, kept as a state machine
  // that resumes after a restart: ids, hashes, the message and its nonce, amounts, the recipient and the deadline are all stored
  // before the step that depends on them. Wallets are not foreign keys on purpose: removing a wallet must never erase the record
  // of money in flight (the stepper then asks for recovery). The unique indexes make a burn or a message belong to one operation.
  `
  CREATE TABLE bridge_ops (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('PLANNED', 'APPROVED', 'SOURCE_SUBMITTED', 'SOURCE_CONFIRMED', 'BRIDGE_PENDING', 'DESTINATION_RECEIVED', 'REQUOTE_REQUIRED', 'DESTINATION_EXECUTION', 'SETTLED', 'DELIVERED', 'RECOVERY_REQUIRED', 'FAILED')),
    adapter TEXT NOT NULL,
    source_chain TEXT NOT NULL,
    dest_chain TEXT NOT NULL,
    source_wallet_id TEXT NOT NULL,
    dest_wallet_id TEXT NOT NULL,
    recipient TEXT NOT NULL,
    source_asset TEXT NOT NULL,
    dest_asset TEXT NOT NULL,
    amount TEXT NOT NULL,
    plan TEXT NOT NULL,
    plan_hash TEXT NOT NULL,
    received_amount TEXT,
    source_txs TEXT NOT NULL DEFAULT '[]',
    dest_txs TEXT NOT NULL DEFAULT '[]',
    source_tx_hash TEXT,
    message TEXT,
    attested_message TEXT,
    attestation TEXT,
    message_hash TEXT,
    nonce TEXT,
    dest_tx_hash TEXT,
    buy_execution_id TEXT,
    deadline_at TEXT,
    note TEXT,
    error TEXT,
    resume_state TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    approved_by TEXT,
    approved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX bridge_ops_state ON bridge_ops (state, next_check_at);
  CREATE INDEX bridge_ops_created ON bridge_ops (created_at DESC);
  CREATE UNIQUE INDEX bridge_ops_source_tx ON bridge_ops (source_tx_hash) WHERE source_tx_hash IS NOT NULL;
  CREATE UNIQUE INDEX bridge_ops_message ON bridge_ops (message_hash) WHERE message_hash IS NOT NULL;
  `,
  // asset_status.detail: the numbers behind a hold, as JSON (the premium found, the smallest buy a price check would pass), so a
  // hold is read against each strategy's own limits instead of keeping every strategy off the token. Additive.
  `
  ALTER TABLE asset_status ADD COLUMN detail TEXT;
  `,
  // credits.converted_from: pot money a conversion bought (a stock buy's stablecoin turned into the one market makers quote the stock
  // against, see engine/conversion.ts), kept for the same token. One credit per conversion. Additive.
  `
  ALTER TABLE credits ADD COLUMN converted_from TEXT;
  CREATE UNIQUE INDEX credits_converted ON credits (converted_from) WHERE converted_from IS NOT NULL;
  `,
  // v19: chain lanes (docs/CHAIN_LANES.md, phase 2). A basket may hold tokens on several chains; its strategy then has one lane per
  // chain, each with a wallet of its own (strategy_lanes; a single-chain strategy has no rows and runs as it always did).
  // credits.reserved_for_lane: the part of a deposit that belongs to another lane (owed there), never spent by the lane it landed on.
  // A split deposit is several credits for one (deposit, strategy), one per lane, so the double-processing guard now includes the
  // lane: the same part of the same deposit still can't be credited twice. Additive for every row that exists.
  `
  ALTER TABLE credits ADD COLUMN reserved_for_lane TEXT;
  DROP INDEX credits_deposit;
  CREATE UNIQUE INDEX credits_deposit ON credits (deposit_id, strategy_id, IFNULL(reserved_for_lane, '')) WHERE deposit_id IS NOT NULL;
  CREATE TABLE strategy_lanes (
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    chain TEXT NOT NULL,
    wallet_id TEXT NOT NULL REFERENCES wallets(id),
    PRIMARY KEY (strategy_id, chain)
  );
  CREATE INDEX strategy_lanes_wallet ON strategy_lanes (wallet_id);
  `,
  // v20: lane transfers (docs/CHAIN_LANES.md, phase 4). A bridge operation is either the owner's (kind 'manual', as before) or the
  // engine moving a strategy's money between its own chains (kind 'lane': strategy_id, provider, the policy it started under, its
  // USD value for the caps, and mode 'paper' for one that only happened on paper). credits.transferred_from: the arrival (or refund)
  // credit of one lane transfer; unique, so a restart can never credit one transfer twice. One payout transaction pays one lane
  // transfer (bridge_ops_lane_payout). Additive for every row that exists.
  `
  ALTER TABLE bridge_ops ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';
  ALTER TABLE bridge_ops ADD COLUMN strategy_id TEXT;
  ALTER TABLE bridge_ops ADD COLUMN provider TEXT;
  ALTER TABLE bridge_ops ADD COLUMN policy_hash TEXT;
  ALTER TABLE bridge_ops ADD COLUMN usd_value REAL;
  ALTER TABLE bridge_ops ADD COLUMN mode TEXT NOT NULL DEFAULT 'live';
  CREATE INDEX bridge_ops_lane ON bridge_ops (created_at) WHERE kind = 'lane';
  CREATE UNIQUE INDEX bridge_ops_lane_payout ON bridge_ops (LOWER(dest_tx_hash)) WHERE kind = 'lane' AND dest_tx_hash IS NOT NULL;
  ALTER TABLE credits ADD COLUMN transferred_from TEXT;
  CREATE UNIQUE INDEX credits_transferred ON credits (transferred_from) WHERE transferred_from IS NOT NULL;
  `,
  // v21: a strategy's lane transfers, looked up by strategy (the money in transit to each lane, on every view of a strategy with lanes).
  `
  CREATE INDEX bridge_ops_strategy ON bridge_ops (strategy_id) WHERE strategy_id IS NOT NULL;
  `,
  // v22 (ADR 0005): lane transfers on by default. A strategy's own switch (on), and the owner's approvals: one per strategy, set of
  // lanes and policy. Installs that still store the old defaults are turned on, unless the owner ever chose (the log, a bridge operation).
  `
  ALTER TABLE strategies ADD COLUMN lane_transfers INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE lane_approvals (
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    lanes_hash TEXT NOT NULL,
    policy_hash TEXT NOT NULL,
    op_id TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    PRIMARY KEY (strategy_id, lanes_hash, policy_hash)
  );
  UPDATE settings SET value = json_set(value, '$.crossChain.enabled', json('true'), '$.crossChain.autoLanes', json('true'))
   WHERE key = 'settings' AND json_type(value, '$.crossChain') = 'object'
     -- Only the old defaults, field for field: any other value is the owner's (the audit log alone is pruned by its row cap).
     AND IFNULL(json_extract(value, '$.crossChain.enabled'), 0) = 0
     AND IFNULL(json_extract(value, '$.crossChain.autoLanes'), 0) = 0
     AND IFNULL(json_extract(value, '$.crossChain.maxBridgeFeePct'), 0.5) = 0.5
     AND IFNULL(json_extract(value, '$.crossChain.minGainPct'), 1) = 1
     AND IFNULL(json_extract(value, '$.crossChain.maxInTransitUsd'), 500) = 500
     AND IFNULL(json_extract(value, '$.crossChain.dailyTransferUsd'), 1000) = 1000
     AND NOT EXISTS (SELECT 1 FROM events WHERE type = 'settings.audit' AND message LIKE 'Cross-chain %')
     -- An install that ever bridged has chosen its switches, whatever the log still holds.
     AND NOT EXISTS (SELECT 1 FROM bridge_ops);
  `,
  // v23: market figures from sources other than the DEX pair (CoinGecko by asset id, …), when the sources were last asked, and the
  // shown price as a sort column. An asset's quote is written to every token sharing its CoinGecko id (index tokens_coingecko).
  `
  ALTER TABLE tokens ADD COLUMN quote TEXT;
  ALTER TABLE tokens ADD COLUMN market_checked_at TEXT;
  ALTER TABLE tokens ADD COLUMN price_usd REAL;
  UPDATE tokens SET price_usd = json_extract(market, '$.priceUsd') WHERE market IS NOT NULL;
  -- A stock token's pool supply is not the company's market cap: no longer shown, so no longer sorted by.
  UPDATE tokens SET market_cap_usd = NULL WHERE asset_class = 'stock';
  `,
  // v24 (ADR 0007): the liquidity measurer's queue, kept across restarts. priority 0: about to be bought, 1: a basket of an enabled
  // strategy, 2: looked at. sizes: own buy sizes besides the ladder (JSON); missing: the sizes a retry still has to measure (JSON,
  // null: the whole ladder). not_before: a retry's backoff; cooldown_until: after repeated failures, a look doesn't bring it back.
  `
  CREATE TABLE IF NOT EXISTS liquidity_due (
    chain TEXT NOT NULL,
    token TEXT NOT NULL,
    priority INTEGER NOT NULL,
    stock INTEGER NOT NULL DEFAULT 0,
    sizes TEXT NOT NULL DEFAULT '[]',
    missing TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    cooldowns INTEGER NOT NULL DEFAULT 0,
    not_before INTEGER NOT NULL DEFAULT 0,
    cooldown_until INTEGER NOT NULL DEFAULT 0,
    queued_at INTEGER NOT NULL,
    PRIMARY KEY (chain, token)
  );
  `,
  // v25: what the owner's list of signed-in browsers shows, and an id to end one by (never the token's hash). A session from before
  // this has no start time: it is worked out from its end.
  `
  ALTER TABLE sessions RENAME TO sessions_v24;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    address TEXT NOT NULL,
    kind TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER,
    last_seen_at INTEGER,
    user_agent TEXT
  );
  INSERT INTO sessions (token_hash, id, address, kind, expires_at)
    SELECT token_hash, lower(hex(randomblob(12))), address, kind, expires_at FROM sessions_v24;
  DROP TABLE sessions_v24;
  `,
  // v26 (ADR 0009): free money API keys put into strategies, by the credit it became: what the daily limit for buying by keys counts, and
  // what tells that money from the rest when a key spends the pot.
  `
  CREATE TABLE IF NOT EXISTS key_funding (
    credit_id TEXT PRIMARY KEY,
    key_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    usd REAL NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS key_funding_created ON key_funding (created_at);
  `,
  // v27 (#98): the owner's watchlist (it was in the browser); when each token's DEX figures were last asked for (market_checked_at also
  // moves with CoinGecko's sweep, so it can't order this one); and companies' shares outstanding from SEC EDGAR (null: none reported).
  `
  CREATE TABLE IF NOT EXISTS watchlist (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (chain, address)
  );
  CREATE TABLE IF NOT EXISTS market_checks (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    dex_at INTEGER NOT NULL,
    PRIMARY KEY (chain, address)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS market_checks_dex ON market_checks (dex_at);
  CREATE INDEX IF NOT EXISTS tokens_favorite ON tokens (chain, address) WHERE favorite = 1;
  CREATE TABLE IF NOT EXISTS company_shares (
    ticker TEXT PRIMARY KEY,
    shares REAL,
    as_of TEXT,
    checked_at INTEGER NOT NULL
  );
  `,
  // v28 (ADR 0014): the wallet pool. wallet_leases: which strategy has a wallet, from when until when (db/lease-store.ts; filled by
  // syncLeases right after). One open exclusive lease per wallet. hd_indexes: the accounts of the recovery phrase ever given a wallet on a
  // chain, kept when a wallet is removed. An account below the highest one that has no wallet now may have had one: it counts as used.
  `
  CREATE TABLE IF NOT EXISTS wallet_leases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    strategy_id TEXT NOT NULL REFERENCES strategies(id) ON DELETE CASCADE,
    shared INTEGER NOT NULL DEFAULT 0,
    leased_at TEXT NOT NULL,
    leased_height INTEGER,
    released_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS wallet_leases_exclusive ON wallet_leases (wallet_id) WHERE released_at IS NULL AND shared = 0;
  CREATE UNIQUE INDEX IF NOT EXISTS wallet_leases_open ON wallet_leases (strategy_id, wallet_id) WHERE released_at IS NULL;
  CREATE INDEX IF NOT EXISTS wallet_leases_wallet ON wallet_leases (wallet_id);
  CREATE TABLE IF NOT EXISTS hd_indexes (
    chain TEXT NOT NULL,
    hd_index INTEGER NOT NULL,
    PRIMARY KEY (chain, hd_index)
  ) WITHOUT ROWID;
  WITH RECURSIVE below(chain, n) AS (
    SELECT chain, MAX(hd_index) FROM wallets WHERE hd_index IS NOT NULL GROUP BY chain
    UNION ALL SELECT chain, n - 1 FROM below WHERE n > 0
  )
  INSERT OR IGNORE INTO hd_indexes (chain, hd_index) SELECT chain, n FROM below;
  `,
  // v29: closing prices by UTC day of what was bought, for the portfolio's charts (market/price-history.ts). source: defillama, or own
  // (the market price this server last saw that day). price_days_asked: the days DefiLlama was asked for, answered or not.
  `
  CREATE TABLE IF NOT EXISTS price_days (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    day TEXT NOT NULL,
    price_usd REAL NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (chain, address, day)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS price_days_asked (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    from_day TEXT NOT NULL,
    to_day TEXT NOT NULL,
    PRIMARY KEY (chain, address)
  ) WITHOUT ROWID;
  `,
  // v30 (ADR 0017): only DEX prices that passed a check are kept. price_witnesses: DefiLlama's price per token, to compare with. What was
  // stored before was never checked (TSLAB at $2.7M): the pairs' figures go, every token is asked for again, and so do the closes noted from them.
  // Buys, funds, settings and the closes DefiLlama gave stay as they are.
  `
  CREATE TABLE IF NOT EXISTS price_witnesses (
    chain TEXT NOT NULL,
    address TEXT NOT NULL,
    price_usd REAL,
    as_of INTEGER NOT NULL,
    asked_at INTEGER NOT NULL,
    PRIMARY KEY (chain, address)
  ) WITHOUT ROWID;
  UPDATE tokens SET
    market = json_set(market, '$.priceUsd', NULL, '$.liquidityUsd', NULL, '$.volume24hUsd', NULL, '$.fdvUsd', NULL, '$.marketCapUsd', NULL,
      '$.priceChange24hPct', NULL, '$.topPairUrl', NULL, '$.updatedAt', '1970-01-01T00:00:00.000Z'),
    liquidity_usd = NULL,
    price_usd = json_extract(quote, '$.priceUsd'),
    change24h = json_extract(quote, '$.change24hPct'),
    volume24h_usd = json_extract(quote, '$.volume24hUsd'),
    market_cap_usd = CASE WHEN asset_class = 'stock' THEN market_cap_usd ELSE json_extract(quote, '$.marketCapUsd') END
    WHERE market IS NOT NULL AND chain != 'mock';
  UPDATE market_checks SET dex_at = 0;
  DELETE FROM price_days WHERE source = 'own';
  `,
  // v31 (ADR 0020): the bounds of one API key. NULL is no bound, so the keys that exist stay as they are. strategies: a JSON list of ids.
  `
  ALTER TABLE api_keys ADD COLUMN strategies TEXT;
  ALTER TABLE api_keys ADD COLUMN daily_buy_usd REAL;
  ALTER TABLE api_keys ADD COLUMN daily_send_usd REAL;
  ALTER TABLE api_keys ADD COLUMN expires_at TEXT;
  `,
  // v32 (ADR 0023): a key made for use from the internet. The keys that exist were not, so the public door takes none of them.
  `
  ALTER TABLE api_keys ADD COLUMN remote INTEGER NOT NULL DEFAULT 0;
  `,
  // v33 (ADR 0029): a removed wallet, strategy or basket keeps its row, out of everything that works with it, for the history that names
  // it. A name left empty: its history was erased too. An address removed under one recovery phrase never blocks an account of another.
  // erased_deposits: deposits whose history was erased, by wallet and transaction: found again, they are not credited again.
  // bridge_ops.arrival_erased: what the transfer paid was credited, on a wallet whose history was erased since (engine/reconcile.ts).
  `
  ALTER TABLE wallets ADD COLUMN removed_at TEXT;
  ALTER TABLE strategies ADD COLUMN removed_at TEXT;
  ALTER TABLE baskets ADD COLUMN removed_at TEXT;
  DROP INDEX wallets_hd;
  CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL AND removed_at IS NULL;
  CREATE TABLE erased_deposits (
    wallet_id TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    PRIMARY KEY (wallet_id, tx_hash)
  ) WITHOUT ROWID;
  ALTER TABLE bridge_ops ADD COLUMN arrival_erased INTEGER NOT NULL DEFAULT 0;
  `,
  // v34: the confirmed buys as the portfolio reads them (store.ts CONFIRMED_BUYS). Written once per buy, when it is confirmed. By date first,
  // for the analytics' ranges; status is constant here, but without it SQLite doesn't count the index as covering.
  // executions_wallet: a wallet's trades (store.ts OF_WALLET). Its condition is always true: only a query that repeats it can use the index.
  `
  CREATE INDEX IF NOT EXISTS executions_bought ON executions (created_at, next_attempt_at, mode, kind, strategy_id, wallet_id, chain, asset_in, asset_out,
    amount_in, actual_out, usd_value, fee_usd, json_extract(params, '$.cash'), json_extract(params, '$.convertFor'), status)
    WHERE status = 'confirmed' AND kind IN ('auto_buy','manual_buy');
  CREATE INDEX IF NOT EXISTS executions_wallet ON executions (wallet_id, created_at DESC, asset_out) WHERE created_at > '';
  `,
  // v35: when a buy went through, which is the day it counts on (store.ts BOUGHT_AT). A row from before has none and counts on the day it was
  // planned: its totals by day stay as they were shown. The index on the confirmed buys now goes by that time.
  `
  ALTER TABLE executions ADD COLUMN confirmed_at TEXT;
  DROP INDEX executions_bought;
  CREATE INDEX executions_bought ON executions (COALESCE(confirmed_at, created_at), next_attempt_at, mode, kind, strategy_id, wallet_id, chain, asset_in,
    asset_out, amount_in, actual_out, usd_value, fee_usd, json_extract(params, '$.cash'), json_extract(params, '$.convertFor'), status)
    WHERE status = 'confirmed' AND kind IN ('auto_buy','manual_buy');
  `,
];

/** Whether opening this database would update it first: that needs the instance lock (lock.ts), or a running engine writes meanwhile. */
export function needsUpdate(path: string): boolean {
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version < MIGRATIONS.length;
  } finally {
    db.close();
  }
}

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // FULL (not NORMAL): a signed transaction is persisted before it is broadcast, and that record must survive a power cut
  // too, otherwise a restart could sign the same buy a second time. Cursor writes are throttled, so the extra fsyncs are rare.
  // journal_size_limit: after a checkpoint the WAL file shrinks back instead of keeping its largest size forever.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; PRAGMA journal_size_limit = 8388608;");
  try {
    migrate(db, path);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** Folds the WAL into the main file and closes: the data directory is then one self-contained, copyable file. */
export function closeDb(db: Db): void {
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch {
    // Closing must not fail on a busy or already closed database.
  }
  try {
    db.close();
  } catch {
    // Already closed.
  }
}

function migrate(db: Db, path: string): void {
  update(db, path);
  tx(db, () => syncLeases(db));
}

function update(db: Db, path: string): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (row.user_version > MIGRATIONS.length)
    throw new DataDirError(
      `The database ${path} was written by a newer version of diversify (schema ${row.user_version}, this version knows ${MIGRATIONS.length}). ` +
        `Start that version, or restore the copy made before the update (${path}.before-v…). Nothing was changed.`,
    );
  if (row.user_version === MIGRATIONS.length) return;
  // Nothing to copy for a new database, and none of an in-memory one.
  const copy = path !== ":memory:" && row.user_version > 0 ? copyBeforeUpdate(db, path, MIGRATIONS.length) : null;
  if (copy) console.log(`Database copied to ${copy} before its update`);
  try {
    // All of them or none: an update that fails leaves the database as it was, and its copy says nothing the database doesn't.
    tx(db, () => {
      for (let v = row.user_version; v < MIGRATIONS.length; v++) db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
    });
  } catch (err) {
    if (copy) rmSync(copy, { force: true });
    throw err;
  }
  try {
    if (copy) dropOldCopies(path);
  } catch (err) {
    console.warn(`An older copy of the database could not be deleted: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Runs fn in a transaction; nested calls join the outer one. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
