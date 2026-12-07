-- Canary Markets indexer schema (Postgres; Supabase or Neon free tier).
-- Amounts are stored as numeric strings of the on-chain integers: raw 1e12
-- fixed point for i128 values, token units (6 decimals) for u64 amounts,
-- ticks and lots for order prices and sizes.

create table if not exists events (
  sig text not null,
  ix int not null,
  slot bigint not null,
  ts timestamptz,
  program text not null,
  name text not null,
  data jsonb not null,
  primary key (sig, ix)
);
create index if not exists events_name_slot on events (name, slot desc);

create table if not exists orders (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  kind text not null,             -- place | cancel
  market text not null, account text not null,
  side smallint, order_type smallint, price numeric, size numeric, filled numeric,
  order_id numeric, client_id numeric, index_is_reference boolean,
  primary key (sig, ix)
);
create index if not exists orders_market on orders (market, slot desc);

create table if not exists fills (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  market text not null, maker text not null, taker text not null,
  price numeric not null, size numeric not null, taker_side smallint not null,
  primary key (sig, ix)
);
create index if not exists fills_market on fills (market, slot desc);

create table if not exists positions (
  account text not null, market int not null,
  base numeric not null, quote numeric not null, collateral numeric not null,
  equity numeric, maintenance numeric,
  slot bigint not null,
  primary key (account, market)
);

create table if not exists funding (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  market text not null, mark numeric not null, cum_funding numeric not null,
  primary key (sig, ix)
);
create index if not exists funding_market on funding (market, slot desc);

create table if not exists liquidations (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  kind text not null,             -- liquidate | adl
  account text not null, market text not null, liquidator text,
  via_book numeric, taken_over numeric, liquidator_fee numeric, insurance_fee numeric,
  insurance_used numeric, adl_deficit_added numeric, haircut numeric, deficit_left numeric,
  primary key (sig, ix)
);
create index if not exists liquidations_slot on liquidations (slot desc);

create table if not exists canary_trades (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  kind text not null,             -- buy | sell | redeem
  pool text not null, side smallint not null,
  shares numeric not null, collateral numeric not null, price_yes_bps int,
  primary key (sig, ix)
);
create index if not exists canary_trades_pool on canary_trades (pool, slot desc);

create table if not exists canary_pools (
  pool text primary key, feed text, threshold_bps int, window_start bigint, window_end bigint,
  status text not null default 'open', outcome smallint, max_dev_bps int, max_gap_secs int,
  slot bigint
);

create table if not exists risk_surface_snapshots (
  risk_market text not null, slot bigint not null, ts timestamptz,
  score numeric, ema numeric, surface numeric, deviation numeric, conf numeric, streak numeric,
  state smallint, max_leverage numeric, cells jsonb,   -- [[{pool, price_yes, depth}]] by threshold x horizon
  primary key (risk_market, slot)
);

create table if not exists limit_changes (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  risk_market text not null,
  field text not null,            -- max_leverage | oi_cap | account_cap | margin_mult | reduce_only | state
  old_value numeric, new_value numeric, target numeric, state smallint,
  primary key (sig, ix)
);
create index if not exists limit_changes_slot on limit_changes (risk_market, slot desc);

create table if not exists feed_updates (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  market_id text not null, trading numeric, reference numeric, deviation_bps int, conf_bps int, divergence_streak int,
  primary key (sig, ix)
);
create index if not exists feed_updates_market on feed_updates (market_id, slot desc);

create table if not exists cursor (
  program text primary key, last_sig text, last_slot bigint
);

-- U3: one receipt per liquidation, with the account's health at both feeds.
create table if not exists liquidation_receipts (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  account text not null, owner text not null, market text not null, unix_ts bigint,
  trading_price numeric, reference_price numeric, mark_price numeric, deviation_bps int,
  equity_at_trading numeric, maintenance_at_trading numeric, margin_ratio_trading_bps numeric,
  equity_at_reference numeric, maintenance_at_reference numeric, margin_ratio_reference_bps numeric,
  unhealthy_at_trading boolean, unhealthy_at_reference boolean,
  dual_feed_required boolean, confirmations smallint, required smallint,
  primary key (sig, ix)
);
create index if not exists receipts_owner on liquidation_receipts (owner, slot desc);
create index if not exists receipts_account on liquidation_receipts (account, slot desc);

-- U4: every posted proof of solvency root.
create table if not exists solvency_roots (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  root text not null, n_accounts int, liabilities numeric, vault_balance numeric, snapshot_slot bigint, seq bigint,
  primary key (sig, ix)
);
create index if not exists solvency_roots_slot on solvency_roots (slot desc);

-- U1, U7, U10, U11: Desert Mode, bonds, the clearing waterfall and governance, one row per event.
create table if not exists clearing_events (
  sig text not null, ix int not null, slot bigint not null, ts timestamptz,
  name text not null, subject text, amount numeric, data jsonb not null,
  primary key (sig, ix)
);
create index if not exists clearing_events_name on clearing_events (name, slot desc);
