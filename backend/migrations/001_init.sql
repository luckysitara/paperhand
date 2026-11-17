-- Paperhands schema. All money/contract amounts are micro units (1_000_000 = $1 or 1 contract).

CREATE TABLE IF NOT EXISTS users (
  id               BIGSERIAL PRIMARY KEY,
  wallet_pubkey    TEXT NOT NULL UNIQUE,
  display_name     TEXT,
  age_confirmed_at TIMESTAMPTZ,
  live_enabled_at  TIMESTAMPTZ,
  declared_country TEXT,
  daily_spend_limit_micro NUMERIC(39,0),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce         TEXT PRIMARY KEY,
  wallet_pubkey TEXT NOT NULL,
  message       TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS seasons (
  id                     BIGSERIAL PRIMARY KEY,
  name                   TEXT NOT NULL,
  starts_at              TIMESTAMPTZ NOT NULL,
  ends_at                TIMESTAMPTZ NOT NULL,
  starting_balance_micro NUMERIC(39,0) NOT NULL,
  status                 TEXT NOT NULL CHECK (status IN ('upcoming','active','closed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_season ON seasons ((status)) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS paper_accounts (
  id              BIGSERIAL PRIMARY KEY,
  user_id         BIGINT NOT NULL REFERENCES users(id),
  season_id       BIGINT NOT NULL REFERENCES seasons(id),
  cash_micro      NUMERIC(39,0) NOT NULL CHECK (cash_micro >= 0),
  fees_paid_micro NUMERIC(39,0) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, season_id)
);

CREATE TABLE IF NOT EXISTS markets (
  market_id       TEXT PRIMARY KEY,
  event_id        TEXT NOT NULL,
  provider        TEXT NOT NULL,
  title           TEXT NOT NULL,
  side_label      TEXT,
  status          TEXT NOT NULL,
  result          TEXT,
  tradable        BOOLEAN NOT NULL DEFAULT false,
  open_time       TIMESTAMPTZ,
  close_time      TIMESTAMPTZ,
  buy_yes_micro   NUMERIC(39,0),
  sell_yes_micro  NUMERIC(39,0),
  buy_no_micro    NUMERIC(39,0),
  sell_no_micro   NUMERIC(39,0),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS markets_event ON markets (event_id);
CREATE INDEX IF NOT EXISTS markets_open ON markets (provider, close_time);

CREATE TABLE IF NOT EXISTS paper_positions (
  id                 BIGSERIAL PRIMARY KEY,
  account_id         BIGINT NOT NULL REFERENCES paper_accounts(id),
  market_id          TEXT NOT NULL REFERENCES markets(market_id),
  side               TEXT NOT NULL CHECK (side IN ('yes','no')),
  contracts_micro    NUMERIC(39,0) NOT NULL DEFAULT 0 CHECK (contracts_micro >= 0),
  cost_basis_micro   NUMERIC(39,0) NOT NULL DEFAULT 0,
  realized_pnl_micro NUMERIC(39,0) NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','won','lost','refunded','sold')),
  settled_at         TIMESTAMPTZ,
  opened_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, market_id, side)
);
CREATE INDEX IF NOT EXISTS paper_positions_open ON paper_positions (market_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS paper_orders (
  id               BIGSERIAL PRIMARY KEY,
  account_id       BIGINT NOT NULL REFERENCES paper_accounts(id),
  market_id        TEXT NOT NULL REFERENCES markets(market_id),
  side             TEXT NOT NULL CHECK (side IN ('yes','no')),
  direction        TEXT NOT NULL CHECK (direction IN ('buy','sell')),
  deposit_micro    NUMERIC(39,0) NOT NULL DEFAULT 0,
  contracts_micro  NUMERIC(39,0) NOT NULL DEFAULT 0,
  avg_price_micro  NUMERIC(39,0) NOT NULL DEFAULT 0,
  fee_micro        NUMERIC(39,0) NOT NULL DEFAULT 0,
  status           TEXT NOT NULL CHECK (status IN ('filled','rejected')),
  reject_reason    TEXT,
  book_snapshot    JSONB,
  idempotency_key  TEXT NOT NULL UNIQUE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only. Balance = SUM(amount_micro); paper_accounts.cash_micro is a cache kept in the same transaction.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id           BIGSERIAL PRIMARY KEY,
  account_id   BIGINT NOT NULL REFERENCES paper_accounts(id),
  kind         TEXT NOT NULL CHECK (kind IN ('grant','buy','sell','fee','payout','refund')),
  amount_micro NUMERIC(39,0) NOT NULL,
  order_id     BIGINT REFERENCES paper_orders(id),
  position_id  BIGINT REFERENCES paper_positions(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ledger_account ON ledger_entries (account_id);

CREATE OR REPLACE FUNCTION ledger_no_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'ledger_entries is append-only'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ledger_immutable ON ledger_entries;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_no_mutation();

CREATE TABLE IF NOT EXISTS live_builds (
  build_id        TEXT PRIMARY KEY,
  user_id         BIGINT NOT NULL REFERENCES users(id),
  kind            TEXT NOT NULL CHECK (kind IN ('buy','sell')),
  market_id       TEXT NOT NULL,
  position_pubkey TEXT,
  deposit_micro   NUMERIC(39,0),
  message_b64     TEXT NOT NULL,
  context         JSONB NOT NULL,
  quote           JSONB NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS live_orders (
  id              BIGSERIAL PRIMARY KEY,
  build_id        TEXT NOT NULL UNIQUE REFERENCES live_builds(build_id),
  user_id         BIGINT NOT NULL REFERENCES users(id),
  kind            TEXT NOT NULL,
  market_id       TEXT NOT NULL,
  position_pubkey TEXT,
  deposit_micro   NUMERIC(39,0),
  status          TEXT NOT NULL CHECK (status IN ('submitted','success','failed')),
  signature       TEXT,
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS equity_snapshots (
  season_id    BIGINT NOT NULL REFERENCES seasons(id),
  user_id      BIGINT NOT NULL REFERENCES users(id),
  equity_micro NUMERIC(39,0) NOT NULL,
  settled_trades INTEGER NOT NULL DEFAULT 0,
  rank         INTEGER NOT NULL,
  taken_at     TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (season_id, user_id, taken_at)
);
CREATE INDEX IF NOT EXISTS equity_latest ON equity_snapshots (season_id, taken_at DESC);

CREATE TABLE IF NOT EXISTS badges (
  id           BIGSERIAL PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES users(id),
  season_id    BIGINT NOT NULL REFERENCES seasons(id),
  kind         TEXT NOT NULL,
  awarded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  mint_address TEXT,
  UNIQUE (user_id, season_id, kind)
);

CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
