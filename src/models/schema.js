'use strict';

/**
 * The database schema, applied on every start.
 *
 * Every statement is idempotent: a new database gets its tables and an
 * existing one is left as it is. Columns are snake_case; the models map them
 * to the camelCase fields the rest of the bot uses.
 */

const { COLORS } = require('../config/constants');

// Any fixed number. It names the lock that stops two instances starting at
// the same moment from creating the same tables at once.
const SCHEMA_LOCK = 7_146_282;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS guild_settings (
  guild_id           text PRIMARY KEY,
  plays_channel_id   text,
  logs_channel_id    text,
  results_channel_id text,
  ping_role_id       text,
  capper_role_id     text,
  unit_value         double precision NOT NULL DEFAULT 0,
  currency_symbol    text NOT NULL DEFAULT '$',
  brand_color        integer NOT NULL DEFAULT ${Number(COLORS.brand)},
  utc_offset         integer NOT NULL DEFAULT 0,
  allow_tailing      boolean NOT NULL DEFAULT true,
  require_image      boolean NOT NULL DEFAULT false,
  auto_thread        boolean NOT NULL DEFAULT false,
  reminder_hours     integer NOT NULL DEFAULT 12,
  reminder_mode      text NOT NULL DEFAULT 'dm',
  public_profiles    boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- Keeps the default in step with the brand colour on databases made earlier.
ALTER TABLE guild_settings ALTER COLUMN brand_color SET DEFAULT ${Number(COLORS.brand)};
-- Whether cappers here may turn on a public record page. Added later.
ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS public_profiles boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS cappers (
  guild_id             text NOT NULL,
  user_id              text NOT NULL,
  username             text NOT NULL,
  display_name         text,
  bio                  text CHECK (char_length(bio) <= 280),
  tier                 text,
  active               boolean NOT NULL DEFAULT true,
  added_by             text,
  wins                 integer NOT NULL DEFAULT 0,
  losses               integer NOT NULL DEFAULT 0,
  pushes               integer NOT NULL DEFAULT 0,
  total_bets           integer NOT NULL DEFAULT 0,
  pending_bets         integer NOT NULL DEFAULT 0,
  units_risked         double precision NOT NULL DEFAULT 0,
  profit               double precision NOT NULL DEFAULT 0,
  roi                  double precision NOT NULL DEFAULT 0,
  win_rate             double precision NOT NULL DEFAULT 0,
  current_streak_type  text,
  current_streak_count integer NOT NULL DEFAULT 0,
  longest_win_streak   integer NOT NULL DEFAULT 0,
  last_graded_at       timestamptz,
  public_slug          text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (guild_id, user_id)
);

CREATE INDEX IF NOT EXISTS cappers_guild_profit_idx ON cappers (guild_id, profit DESC);

-- The link of a capper's public record page, or NULL while it is off. Added later.
ALTER TABLE cappers ADD COLUMN IF NOT EXISTS public_slug text;
CREATE UNIQUE INDEX IF NOT EXISTS cappers_public_slug_idx ON cappers (public_slug) WHERE public_slug IS NOT NULL;
-- "Every server this member is a capper in", for the dashboard's server list.
CREATE INDEX IF NOT EXISTS cappers_user_idx ON cappers (user_id);

CREATE TABLE IF NOT EXISTS betslips (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  guild_id         text NOT NULL,
  capper_id        text NOT NULL,
  capper_name      text,
  message_id       text NOT NULL UNIQUE,
  channel_id       text,
  platform         text NOT NULL,
  sport            text NOT NULL,
  bet_type         text NOT NULL,
  confidence       text DEFAULT 'standard',
  title            text NOT NULL,
  description      text NOT NULL,
  units            double precision NOT NULL CHECK (units >= 0),
  american_odds    text NOT NULL,
  decimal_odds     double precision NOT NULL,
  betslip_link     text,
  image_url        text,
  image_name       text,
  status           text NOT NULL DEFAULT 'pending',
  net_units        double precision NOT NULL DEFAULT 0,
  graded_by        text,
  graded_at        timestamptz,
  reminder_sent_at timestamptz,
  grade_history    jsonb NOT NULL DEFAULT '[]',
  edited_at        timestamptz,
  edit_history     jsonb NOT NULL DEFAULT '[]',
  legs             jsonb NOT NULL DEFAULT '[]',
  tailed_by        text[] NOT NULL DEFAULT '{}',
  faded_by         text[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- "This capper's bets in this guild, newest first" and "this guild's bets in
-- a date range, optionally by status".
CREATE INDEX IF NOT EXISTS betslips_guild_capper_created_idx ON betslips (guild_id, capper_id, created_at DESC);
CREATE INDEX IF NOT EXISTS betslips_guild_status_created_idx ON betslips (guild_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS betslips_guild_created_idx ON betslips (guild_id, created_at DESC);
CREATE INDEX IF NOT EXISTS betslips_status_idx ON betslips (status);

-- Server management: which channel and role plays which part, the persistent
-- panel messages, and editable panel text. One row per server.
CREATE TABLE IF NOT EXISTS server_config (
  guild_id   text PRIMARY KEY,
  channels   jsonb NOT NULL DEFAULT '{}',
  roles      jsonb NOT NULL DEFAULT '{}',
  panels     jsonb NOT NULL DEFAULT '{}',
  options    jsonb NOT NULL DEFAULT '{}',
  ticket_seq integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tickets (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  guild_id     text NOT NULL,
  number       integer NOT NULL,
  channel_id   text UNIQUE,
  user_id      text NOT NULL,
  type         text NOT NULL,
  subject      text,
  details      text,
  status       text NOT NULL DEFAULT 'open',
  claimed_by   text,
  closed_by    text,
  close_reason text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  UNIQUE (guild_id, number)
);

-- One open ticket per member, enforced by the database so two quick clicks
-- cannot open two.
CREATE UNIQUE INDEX IF NOT EXISTS tickets_one_open_per_member ON tickets (guild_id, user_id) WHERE status = 'open';

-- Dashboard logins. The browser holds a random token; only its keyed hash is
-- stored here, so a copy of this table cannot be used to log in. guilds is
-- the member's server list from Discord at login: id, name, icon, owner and
-- permissions, nothing else.
CREATE TABLE IF NOT EXISTS dashboard_sessions (
  id          text PRIMARY KEY,
  user_id     text NOT NULL,
  username    text NOT NULL,
  avatar      text,
  guilds      jsonb NOT NULL DEFAULT '[]',
  csrf        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS dashboard_sessions_expiry ON dashboard_sessions (expires_at);

-- top.gg votes, one row per vote. A vote in the last 24 hours unlocks posting
-- picks and adding cappers. Rows older than 90 days are swept.
CREATE TABLE IF NOT EXISTS topgg_votes (
  id          text PRIMARY KEY,
  user_id     text NOT NULL,
  username    text,
  weight      integer NOT NULL DEFAULT 1,
  source      text NOT NULL DEFAULT 'webhook',
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz
);
CREATE INDEX IF NOT EXISTS topgg_votes_user ON topgg_votes (user_id, created_at DESC);

-- Members who pressed "Don't message me again" on a DM from the team.
CREATE TABLE IF NOT EXISTS dm_optouts (
  user_id     text PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Slip links: each matched slip under a short code, for its page at /s/<code>
-- and the redirects to each book. result is what the slip service returned
-- (books, prices, legs, links); lines are the numbers written in the pick.
-- Kept seven days past expires_at, then swept.
CREATE TABLE IF NOT EXISTS slip_shares (
  code        text PRIMARY KEY,
  guild_id    text,
  result      jsonb NOT NULL,
  lines       jsonb NOT NULL DEFAULT '[]',
  clicks      integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS slip_shares_expiry ON slip_shares (expires_at);
`;

/**
 * Create whatever is missing, in one transaction. The advisory lock is
 * released at commit, which also works through Neon's PgBouncer pooler.
 */
async function applySchema(client) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
    await client.query(SCHEMA);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

module.exports = { SCHEMA, applySchema };
