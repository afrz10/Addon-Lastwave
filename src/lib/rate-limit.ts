import { createHash } from 'node:crypto';
import { asRows, getDatabase } from './database.js';

export type RateLimitResult = {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
};

export async function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): Promise<RateLimitResult> {
  const sql = getDatabase();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const keyHash = createHash('sha256').update(key, 'utf8').digest('hex');
  const rows = asRows(await sql`
    INSERT INTO rate_limit_buckets (key_hash, window_start_ms, hits)
    VALUES (${keyHash}, ${windowStart}, 1)
    ON CONFLICT (key_hash) DO UPDATE SET
      window_start_ms = CASE
        WHEN rate_limit_buckets.window_start_ms < ${windowStart} THEN ${windowStart}
        ELSE rate_limit_buckets.window_start_ms
      END,
      hits = CASE
        WHEN rate_limit_buckets.window_start_ms < ${windowStart} THEN 1
        ELSE rate_limit_buckets.hits + 1
      END,
      updated_at = now()
    RETURNING hits
  `);
  const hits = Number(rows[0]?.hits ?? limit + 1);
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
  return {
    allowed: hits <= limit,
    retryAfterSeconds,
    remaining: Math.max(0, limit - hits),
  };
}
