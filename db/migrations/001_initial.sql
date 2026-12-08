CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS admin_sessions_expiry_idx
  ON admin_sessions (expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS addon_tokens (
  id uuid PRIMARY KEY,
  name varchar(80) NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix varchar(12) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  CHECK (length(name) > 0)
);

CREATE INDEX IF NOT EXISTS addon_tokens_live_idx
  ON addon_tokens (created_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS catalog_tracks (
  id uuid PRIMARY KEY,
  title varchar(240) NOT NULL,
  artist varchar(240) NOT NULL,
  album varchar(240),
  duration integer NOT NULL CHECK (duration BETWEEN 1 AND 86400),
  rights_confirmed boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(title) > 0),
  CHECK (length(artist) > 0)
);

CREATE INDEX IF NOT EXISTS catalog_tracks_active_title_idx
  ON catalog_tracks (lower(title))
  WHERE active AND rights_confirmed;

CREATE TABLE IF NOT EXISTS catalog_sources (
  id uuid PRIMARY KEY,
  name varchar(100) NOT NULL,
  authorization_reference_url text NOT NULL,
  rights_confirmed boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(name) > 0),
  CHECK (authorization_reference_url ~ '^https://')
);

CREATE UNIQUE INDEX IF NOT EXISTS catalog_sources_name_lower_idx
  ON catalog_sources (lower(name));

CREATE TABLE IF NOT EXISTS catalog_renditions (
  id uuid PRIMARY KEY,
  track_id uuid NOT NULL REFERENCES catalog_tracks(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES catalog_sources(id) ON DELETE RESTRICT,
  quality varchar(16) NOT NULL CHECK (quality IN ('hi_res', 'lossless', 'high', 'atmos')),
  url text NOT NULL,
  format varchar(16) NOT NULL CHECK (format IN ('flac', 'mp3', 'aac', 'm4a', 'wav', 'alac', 'opus', 'dash')),
  codec varchar(32) NOT NULL,
  container varchar(20) NOT NULL,
  sample_rate integer NOT NULL CHECK (sample_rate BETWEEN 8000 AND 384000),
  bit_depth smallint CHECK (bit_depth IS NULL OR bit_depth IN (8, 16, 24, 32)),
  bitrate integer CHECK (bitrate IS NULL OR bitrate BETWEEN 8000 AND 20000000),
  atmos boolean NOT NULL DEFAULT false,
  audio_mode varchar(24),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (url ~ '^https://'),
  CHECK ((quality = 'atmos') = atmos),
  CHECK (NOT atmos OR (sample_rate = 48000 AND audio_mode = 'DOLBY_ATMOS' AND codec = 'eac3-joc')),
  CHECK (
    (quality = 'atmos' AND format = 'dash' AND container = 'mp4' AND bit_depth IS NULL)
    OR (quality = 'hi_res' AND bit_depth IS NOT NULL AND bit_depth = 24 AND sample_rate >= 44100
        AND format IN ('flac', 'alac', 'wav', 'dash') AND audio_mode IS NULL)
    OR (quality = 'lossless' AND bit_depth IS NOT NULL AND bit_depth = 16 AND sample_rate = 44100
        AND format IN ('flac', 'alac', 'wav', 'dash') AND audio_mode IS NULL)
    OR (quality = 'high' AND bit_depth IS NULL AND format IN ('mp3', 'aac', 'm4a', 'opus', 'dash')
        AND audio_mode IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS catalog_renditions_track_idx
  ON catalog_renditions (track_id, quality)
  WHERE active;

CREATE INDEX IF NOT EXISTS catalog_renditions_source_idx
  ON catalog_renditions (source_id)
  WHERE active;

CREATE TABLE IF NOT EXISTS daily_usage (
  day date NOT NULL,
  token_id uuid NOT NULL REFERENCES addon_tokens(id) ON DELETE RESTRICT,
  searches integer NOT NULL DEFAULT 0 CHECK (searches >= 0),
  successful_streams integer NOT NULL DEFAULT 0 CHECK (successful_streams >= 0),
  PRIMARY KEY (day, token_id)
);

CREATE INDEX IF NOT EXISTS daily_usage_day_idx
  ON daily_usage (day DESC);

CREATE TABLE IF NOT EXISTS security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_type varchar(16) NOT NULL CHECK (actor_type IN ('admin', 'addon', 'system')),
  actor_id text,
  event_type varchar(64) NOT NULL,
  resource_type varchar(32),
  resource_id text,
  client_hash text CHECK (client_hash IS NULL OR client_hash ~ '^[0-9a-f]{64}$'),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_events_created_idx
  ON security_events (created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  key_hash text PRIMARY KEY CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  window_start_ms bigint NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
