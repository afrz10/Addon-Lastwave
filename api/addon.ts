import type { VercelRequest, VercelResponse } from '../src/lib/types.js';
import { asRows, getDatabase } from '../src/lib/database.js';
import { clientFingerprint, HttpError, queryValue, sendApiError, sendJson } from '../src/lib/http.js';
import { LASTWAVE_MANIFEST, parseAddonRoute, toLastWaveSearchTrack, toLastWaveStream } from '../src/lib/lastwave.js';
import { consumeRateLimit } from '../src/lib/rate-limit.js';
import { hashToken, isValidAddonToken, normalizeAddonToken } from '../src/lib/tokens.js';
import { isUuid, normalizeQuality } from '../src/lib/validation.js';

async function resolveToken(token: string): Promise<{ id: string }> {
  const sql = getDatabase();
  const rows = asRows(await sql`
    SELECT id
    FROM addon_tokens
    WHERE token_hash = ${hashToken(token)} AND revoked_at IS NULL
    LIMIT 1
  `);
  if (rows.length === 0) throw new HttpError(404, 'Not found.');
  return { id: String(rows[0].id) };
}

async function applyRateLimit(key: string, limit: number, res: VercelResponse): Promise<void> {
  const rate = await consumeRateLimit(key, limit, 60_000);
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(rate.remaining));
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSeconds));
    throw new HttpError(429, 'Request limit exceeded.', { 'Retry-After': String(rate.retryAfterSeconds) });
  }
}

function parseAtmos(value: string | undefined): 'auto' | 'none' {
  if (value === undefined || value === '') return 'auto';
  const normalized = value.toLowerCase();
  if (normalized === 'auto' || normalized === 'none') return normalized;
  throw new HttpError(400, 'Atmos option is invalid.');
}

async function search(tokenId: string, req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  const rawQuery = queryValue(req.query.q)?.trim() ?? '';
  if (rawQuery.length > 200) throw new HttpError(400, 'Search query is too long.');
  const rawQuality = queryValue(req.query.quality);
  const quality = normalizeQuality(rawQuality);
  const atmos = parseAtmos(queryValue(req.query.atmos));
  if (rawQuality && !quality) throw new HttpError(400, 'Quality tier is invalid.');
  if (!rawQuery) return sendJson(res, 200, { tracks: [] }, true);

  const sql = getDatabase();
  const rows = asRows(await sql`
    WITH matching AS (
      SELECT DISTINCT ON (t.id)
        t.id::text AS id,
        t.title,
        t.artist,
        t.album,
        t.duration,
        r.format,
        r.quality,
        ts_rank_cd(
          to_tsvector('simple', concat_ws(' ', t.title, t.artist, coalesce(t.album, ''))),
          plainto_tsquery('simple', ${rawQuery})
        ) AS match_rank
      FROM catalog_tracks t
      JOIN catalog_renditions r ON r.track_id = t.id
      JOIN catalog_sources s ON s.id = r.source_id AND s.enabled = true AND s.rights_confirmed = true
      WHERE t.active = true
        AND t.rights_confirmed = true
        AND r.active = true
        AND (
          to_tsvector('simple', concat_ws(' ', t.title, t.artist, coalesce(t.album, ''))) @@ plainto_tsquery('simple', ${rawQuery})
          OR position(lower(${rawQuery}) in lower(t.title)) > 0
          OR position(lower(${rawQuery}) in lower(t.artist)) > 0
          OR position(lower(${rawQuery}) in lower(coalesce(t.album, ''))) > 0
        )
        AND (
          (${quality === 'atmos' && atmos === 'auto'} AND r.atmos = true)
          OR
          (${quality !== 'atmos'} AND r.atmos = false AND (
            ${quality === null} OR r.quality = ${quality} OR (${quality === 'hi_res'} AND r.quality = 'lossless')
          ))
        )
      ORDER BY t.id,
        CASE WHEN r.quality = ${quality} THEN 0 ELSE 1 END,
        r.sample_rate DESC,
        r.bit_depth DESC NULLS LAST
    )
    SELECT id, title, artist, album, duration, format, quality, match_rank
    FROM matching
    ORDER BY match_rank DESC, (lower(title) = lower(${rawQuery})) DESC, lower(title)
    LIMIT 15
  `);

  const recorded = asRows(await sql`
    WITH live_token AS (
      UPDATE addon_tokens SET last_used_at = now()
      WHERE id = ${tokenId}::uuid AND revoked_at IS NULL
      RETURNING id
    )
    INSERT INTO daily_usage (day, token_id, searches, successful_streams)
    SELECT (now() AT TIME ZONE 'UTC')::date, live_token.id, 1, 0
    FROM live_token
    ON CONFLICT (day, token_id) DO UPDATE SET searches = daily_usage.searches + 1
    RETURNING token_id
  `);
  if (recorded.length === 0) throw new HttpError(404, 'Not found.');

  return sendJson(res, 200, {
    tracks: rows.map((row) => toLastWaveSearchTrack({
      id: String(row.id),
      title: String(row.title),
      artist: String(row.artist),
      album: row.album === null ? null : String(row.album),
      duration: Number(row.duration),
      format: String(row.format),
      quality: String(row.quality) as 'hi_res' | 'lossless' | 'high' | 'atmos',
    })),
  }, true);
}

async function stream(tokenId: string, req: VercelRequest, res: VercelResponse, trackId: string): Promise<VercelResponse> {
  if (!isUuid(trackId)) throw new HttpError(404, 'Not found.');
  const rawQuality = queryValue(req.query.quality);
  const requestedQuality = normalizeQuality(rawQuality);
  if (rawQuality && !requestedQuality) throw new HttpError(400, 'Quality tier is invalid.');
  const atmos = parseAtmos(queryValue(req.query.atmos));
  const sql = getDatabase();
  const rows = asRows(await sql`
    SELECT
      r.url, r.format, r.codec, r.container, r.sample_rate,
      r.bit_depth, r.bitrate, r.quality, r.audio_mode
    FROM catalog_tracks t
    JOIN catalog_renditions r ON r.track_id = t.id
    JOIN catalog_sources s ON s.id = r.source_id AND s.enabled = true AND s.rights_confirmed = true
    WHERE t.id = ${trackId}::uuid
      AND t.active = true
      AND t.rights_confirmed = true
      AND r.active = true
      AND (
        (${requestedQuality === 'atmos' && atmos === 'auto'} AND r.atmos = true)
        OR
        (${requestedQuality !== 'atmos'} AND r.atmos = false AND (
          ${requestedQuality === null} OR r.quality = ${requestedQuality} OR (${requestedQuality === 'hi_res'} AND r.quality = 'lossless')
        ))
      )
    ORDER BY
      CASE WHEN r.quality = ${requestedQuality} THEN 0 ELSE 1 END,
      r.sample_rate DESC,
      r.bit_depth DESC NULLS LAST
    LIMIT 1
  `);
  if (rows.length === 0) throw new HttpError(404, 'Not found.');

  const record = rows[0];
  const recorded = asRows(await sql`
    WITH live_token AS (
      UPDATE addon_tokens SET last_used_at = now()
      WHERE id = ${tokenId}::uuid AND revoked_at IS NULL
      RETURNING id
    )
    INSERT INTO daily_usage (day, token_id, searches, successful_streams)
    SELECT (now() AT TIME ZONE 'UTC')::date, live_token.id, 0, 1
    FROM live_token
    ON CONFLICT (day, token_id) DO UPDATE SET successful_streams = daily_usage.successful_streams + 1
    RETURNING token_id
  `);
  if (recorded.length === 0) throw new HttpError(404, 'Not found.');

  return sendJson(res, 200, toLastWaveStream({
    url: String(record.url),
    format: String(record.format),
    codec: String(record.codec),
    container: String(record.container),
    sample_rate: Number(record.sample_rate),
    bit_depth: record.bit_depth === null ? null : Number(record.bit_depth),
    bitrate: record.bitrate === null ? null : Number(record.bitrate),
    quality: String(record.quality) as 'hi_res' | 'lossless' | 'high' | 'atmos',
    audio_mode: record.audio_mode === null ? null : String(record.audio_mode),
  }), true);
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<VercelResponse | void> {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, User-Agent');
    res.setHeader('Access-Control-Expose-Headers', 'X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After');
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET, OPTIONS');
      return sendJson(res, 405, { error: 'Method not allowed.' }, true);
    }

    const route = parseAddonRoute(queryValue(req.query.path));
    const rawToken = queryValue(req.query.token);
    if (!route || !isValidAddonToken(rawToken)) throw new HttpError(404, 'Not found.');
    const token = normalizeAddonToken(rawToken);
    const fingerprint = clientFingerprint(req);
    await applyRateLimit(`addon-auth:${fingerprint}`, 120, res);
    const tokenRecord = await resolveToken(token);
    await applyRateLimit(`addon:${tokenRecord.id}:${fingerprint}`, 90, res);

    if (route.type === 'manifest') {
      const liveToken = asRows(await getDatabase()`
        UPDATE addon_tokens SET last_used_at = now()
        WHERE id = ${tokenRecord.id}::uuid AND revoked_at IS NULL
        RETURNING id
      `);
      if (liveToken.length === 0) throw new HttpError(404, 'Not found.');
      return sendJson(res, 200, LASTWAVE_MANIFEST, true);
    }
    if (route.type === 'search') return await search(tokenRecord.id, req, res);
    return await stream(tokenRecord.id, req, res, route.id);
  } catch (error) {
    return sendApiError(res, error, true);
  }
}
