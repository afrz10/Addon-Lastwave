import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '../src/lib/types.js';
import { asRows, getDatabase, isDatabaseConfigured } from '../src/lib/database.js';
import { assertSameOrigin, clientFingerprint, HttpError, methodNotAllowed, queryValue, readJsonBody, sendApiError, sendJson } from '../src/lib/http.js';
import { isValidPasswordHash, verifyPassword } from '../src/lib/password.js';
import { consumeRateLimit } from '../src/lib/rate-limit.js';
import { createAddonToken as makeAddonToken, addonRootPath, hashToken } from '../src/lib/tokens.js';
import { parseCatalogInput, parseCatalogSourceInput, isUuid } from '../src/lib/validation.js';

const COOKIE_NAME = 'afruz_admin_session';
const SESSION_DURATION_MS = 8 * 60 * 60 * 1000;
const SESSION_COOKIE_MAX_AGE = SESSION_DURATION_MS / 1000;

function sessionCookie(req: VercelRequest): string | undefined {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return undefined;
  for (const piece of header.split(';')) {
    const [name, ...value] = piece.trim().split('=');
    if (name === COOKIE_NAME) return value.join('=');
  }
  return undefined;
}

function cookieHeader(req: VercelRequest, token: string, maxAge: number): string {
  const host = String(req.headers.host ?? '');
  const secure = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1' || !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  return `${COOKIE_NAME}=${token}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

function setSessionCookie(res: VercelResponse, req: VercelRequest, token: string): void {
  res.setHeader('Set-Cookie', cookieHeader(req, token, SESSION_COOKIE_MAX_AGE));
}

function clearSessionCookie(res: VercelResponse, req: VercelRequest): void {
  res.setHeader('Set-Cookie', cookieHeader(req, '', 0));
}

function actionOf(req: VercelRequest): string {
  return queryValue(req.query.action) ?? '';
}

async function requireAdmin(req: VercelRequest): Promise<string> {
  const raw = sessionCookie(req);
  if (!raw || !/^[a-f0-9]{64}$/.test(raw)) throw new HttpError(401, 'Sign in is required.');
  const sessionHash = createHash('sha256').update(raw, 'utf8').digest('hex');
  const sql = getDatabase();
  const sessions = asRows(await sql`
    SELECT token_hash
    FROM admin_sessions
    WHERE token_hash = ${sessionHash}
      AND revoked_at IS NULL
      AND expires_at > now()
    LIMIT 1
  `);
  if (sessions.length === 0) throw new HttpError(401, 'Sign in is required.');

  const rate = await consumeRateLimit(`admin:${sessionHash}:${clientFingerprint(req)}`, 120, 60_000);
  if (!rate.allowed) throw new HttpError(429, 'Too many requests.', { 'Retry-After': String(rate.retryAfterSeconds) });
  return sessionHash;
}

async function createSession(req: VercelRequest, res: VercelResponse, password: string): Promise<VercelResponse> {
  const configuredHash = process.env.ADMIN_PASSWORD_HASH;
  if (!isValidPasswordHash(configuredHash)) throw new HttpError(503, 'Administrator sign-in is not configured.');

  const sql = getDatabase();
  const fingerprint = clientFingerprint(req);
  const rate = await consumeRateLimit(`login:${fingerprint}`, 5, 15 * 60_000);
  if (!rate.allowed) throw new HttpError(429, 'Too many sign-in attempts. Try again later.', { 'Retry-After': String(rate.retryAfterSeconds) });

  if (!(await verifyPassword(password, configuredHash))) {
    const details = JSON.stringify({ reason: 'invalid_password' });
    await sql`
      INSERT INTO security_events (actor_type, actor_id, event_type, client_hash, details)
      VALUES ('system', 'admin-login', 'admin.login.failed', ${fingerprint}, ${details}::jsonb)
    `;
    throw new HttpError(401, 'Email or password is incorrect.');
  }

  const rawToken = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();
  const details = JSON.stringify({ expiresInHours: 8 });
  await sql.transaction([
    sql`INSERT INTO admin_sessions (token_hash, expires_at) VALUES (${tokenHash}, ${expiresAt})`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, client_hash, details)
        VALUES ('admin', 'admin', 'admin.login.succeeded', ${fingerprint}, ${details}::jsonb)`,
  ]);
  setSessionCookie(res, req, rawToken);
  return sendJson(res, 200, { authenticated: true, expiresAt });
}

async function readSession(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  const configured = isDatabaseConfigured() && isValidPasswordHash(process.env.ADMIN_PASSWORD_HASH);
  const raw = sessionCookie(req);
  if (!configured || !raw || !/^[a-f0-9]{64}$/.test(raw)) {
    return sendJson(res, 200, { authenticated: false, configured });
  }
  const tokenHash = createHash('sha256').update(raw, 'utf8').digest('hex');
  const rows = asRows(await getDatabase()`
    SELECT expires_at FROM admin_sessions
    WHERE token_hash = ${tokenHash} AND revoked_at IS NULL AND expires_at > now()
    LIMIT 1
  `);
  if (rows.length === 0) {
    clearSessionCookie(res, req);
    return sendJson(res, 200, { authenticated: false, configured: true });
  }
  return sendJson(res, 200, { authenticated: true, configured: true, expiresAt: rows[0].expires_at });
}

async function logout(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const raw = sessionCookie(req);
  if (raw && /^[a-f0-9]{64}$/.test(raw)) {
    const tokenHash = createHash('sha256').update(raw, 'utf8').digest('hex');
    const fingerprint = clientFingerprint(req);
    const sql = getDatabase();
    await sql.transaction([
      sql`UPDATE admin_sessions SET revoked_at = now() WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`,
      sql`INSERT INTO security_events (actor_type, actor_id, event_type, client_hash)
          VALUES ('admin', 'admin', 'admin.logout', ${fingerprint})`,
    ]);
  }
  clearSessionCookie(res, req);
  return sendJson(res, 200, { authenticated: false });
}

async function readOverview(): Promise<Record<string, number>> {
  const sql = getDatabase();
  const rows = asRows(await sql`
    SELECT
      (SELECT count(DISTINCT t.id)
       FROM catalog_tracks t
       JOIN catalog_renditions r ON r.track_id = t.id
       JOIN catalog_sources s ON s.id = r.source_id
       WHERE t.active AND t.rights_confirmed AND r.active AND s.enabled AND s.rights_confirmed) AS active_tracks,
      (SELECT count(*) FROM addon_tokens WHERE revoked_at IS NULL) AS active_tokens,
      (SELECT coalesce(sum(searches), 0) FROM daily_usage WHERE day >= (now() AT TIME ZONE 'UTC')::date - 29) AS searches_30d,
      (SELECT coalesce(sum(successful_streams), 0) FROM daily_usage WHERE day >= (now() AT TIME ZONE 'UTC')::date - 29) AS streams_30d,
      (SELECT count(*) FROM security_events WHERE created_at >= now() - interval '24 hours') AS events_24h
  `);
  const row = rows[0] ?? {};
  return {
    activeTracks: Number(row.active_tracks ?? 0),
    activeTokens: Number(row.active_tokens ?? 0),
    searches30d: Number(row.searches_30d ?? 0),
    streams30d: Number(row.streams_30d ?? 0),
    events24h: Number(row.events_24h ?? 0),
  };
}

async function listCatalog(): Promise<Record<string, unknown>[]> {
  const sql = getDatabase();
  return asRows(await sql`
    SELECT
      t.id, t.title, t.artist, t.album, t.duration, t.active, t.rights_confirmed,
      t.created_at, t.updated_at,
      coalesce(
        json_agg(json_build_object(
          'id', r.id,
          'quality', r.quality,
          'format', r.format,
          'sampleRate', r.sample_rate,
          'bitDepth', r.bit_depth,
          'sourceName', s.name,
          'sourceHost', regexp_replace(r.url, '^https://([^/:]+).*$', '\\1'),
          'sourceEnabled', coalesce(s.enabled AND s.rights_confirmed, false),
          'active', r.active
        )) FILTER (WHERE r.id IS NOT NULL),
        '[]'::json
      ) AS renditions
    FROM catalog_tracks t
    LEFT JOIN catalog_renditions r ON r.track_id = t.id
    LEFT JOIN catalog_sources s ON s.id = r.source_id
    GROUP BY t.id
    ORDER BY t.created_at DESC
    LIMIT 200
  `);
}

async function listProviders(): Promise<Record<string, unknown>[]> {
  const sql = getDatabase();
  return asRows(await sql`
    SELECT
      s.id,
      s.name,
      s.authorization_reference_url,
      s.rights_confirmed,
      s.enabled,
      s.created_at,
      count(r.id) FILTER (WHERE r.active AND t.active AND t.rights_confirmed AND s.enabled AND s.rights_confirmed) AS active_renditions,
      count(DISTINCT t.id) FILTER (WHERE r.active AND t.active AND t.rights_confirmed AND s.enabled AND s.rights_confirmed) AS active_tracks,
      max(r.created_at) AS last_added
    FROM catalog_sources s
    LEFT JOIN catalog_renditions r ON r.source_id = s.id
    LEFT JOIN catalog_tracks t ON t.id = r.track_id
    GROUP BY s.id
    ORDER BY s.created_at DESC
    LIMIT 100
  `);
}

async function createProvider(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const input = parseCatalogSourceInput(readJsonBody(req));
  const sql = getDatabase();
  const duplicate = asRows(await sql`
    SELECT id FROM catalog_sources WHERE lower(name) = lower(${input.name}) LIMIT 1
  `);
  if (duplicate.length > 0) throw new HttpError(409, 'A source with this name already exists.');

  const id = randomUUID();
  const fingerprint = clientFingerprint(req);
  const details = JSON.stringify({ name: input.name });
  await sql.transaction([
    sql`INSERT INTO catalog_sources (id, name, authorization_reference_url, rights_confirmed)
        VALUES (${id}::uuid, ${input.name}, ${input.authorizationReferenceUrl}, true)`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash, details)
        VALUES ('admin', 'admin', 'provider.source.created', 'source', ${id}, ${fingerprint}, ${details}::jsonb)`,
  ]);
  return sendJson(res, 201, { id, name: input.name, enabled: true });
}

async function setProviderEnabled(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const id = queryValue(req.query.id);
  if (!isUuid(id)) throw new HttpError(400, 'Source ID is invalid.');
  const body = readJsonBody(req);
  if (typeof body.enabled !== 'boolean') throw new HttpError(422, 'Enabled must be true or false.');
  const sql = getDatabase();
  const existing = asRows(await sql`SELECT id FROM catalog_sources WHERE id = ${id}::uuid LIMIT 1`);
  if (existing.length === 0) throw new HttpError(404, 'Source not found.');
  const fingerprint = clientFingerprint(req);
  const details = JSON.stringify({ enabled: body.enabled });
  await sql.transaction([
    sql`UPDATE catalog_sources SET enabled = ${body.enabled}, updated_at = now() WHERE id = ${id}::uuid`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash, details)
        VALUES ('admin', 'admin', 'provider.source.updated', 'source', ${id}, ${fingerprint}, ${details}::jsonb)`,
  ]);
  return sendJson(res, 200, { id, enabled: body.enabled });
}

async function readUsage(): Promise<Record<string, unknown>[]> {
  const sql = getDatabase();
  return asRows(await sql`
    SELECT day::text AS day,
      sum(searches)::integer AS searches,
      sum(successful_streams)::integer AS successful_streams
    FROM daily_usage
    WHERE day >= (now() AT TIME ZONE 'UTC')::date - 29
    GROUP BY day
    ORDER BY day DESC
    LIMIT 30
  `);
}

async function readEvents(): Promise<Record<string, unknown>[]> {
  const sql = getDatabase();
  return asRows(await sql`
    SELECT id, actor_type, event_type, resource_type, resource_id, details, created_at
    FROM security_events
    ORDER BY created_at DESC
    LIMIT 100
  `);
}

async function createCatalogEntry(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const input = parseCatalogInput(readJsonBody(req));
  const sql = getDatabase();
  const sources = asRows(await sql`
    SELECT id FROM catalog_sources
    WHERE id = ${input.rendition.sourceId}::uuid AND enabled = true AND rights_confirmed = true
    LIMIT 1
  `);
  if (sources.length === 0) throw new HttpError(422, 'Choose an enabled, rights-confirmed source.');

  const trackId = randomUUID();
  const renditionId = randomUUID();
  const fingerprint = clientFingerprint(req);
  const details = JSON.stringify({ sourceId: input.rendition.sourceId, quality: input.rendition.quality });
  await sql.transaction([
    sql`INSERT INTO catalog_tracks (id, title, artist, album, duration, rights_confirmed)
        VALUES (${trackId}::uuid, ${input.title}, ${input.artist}, ${input.album}, ${input.duration}, true)`,
    sql`INSERT INTO catalog_renditions
          (id, track_id, source_id, quality, url, format, codec, container, sample_rate, bit_depth, bitrate, atmos, audio_mode)
        VALUES
          (${renditionId}::uuid, ${trackId}::uuid, ${input.rendition.sourceId}::uuid, ${input.rendition.quality},
           ${input.rendition.url}, ${input.rendition.format}, ${input.rendition.codec}, ${input.rendition.container},
           ${input.rendition.sampleRate}, ${input.rendition.bitDepth}, ${input.rendition.bitrate},
           ${input.rendition.atmos}, ${input.rendition.audioMode})`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash, details)
        VALUES ('admin', 'admin', 'catalog.track.created', 'track', ${trackId}, ${fingerprint}, ${details}::jsonb)`,
  ]);
  return sendJson(res, 201, { id: trackId, title: input.title, artist: input.artist });
}

async function disableCatalogEntry(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const id = queryValue(req.query.id);
  if (!isUuid(id)) throw new HttpError(400, 'Track ID is invalid.');
  const sql = getDatabase();
  const exists = asRows(await sql`SELECT id FROM catalog_tracks WHERE id = ${id}::uuid LIMIT 1`);
  if (exists.length === 0) throw new HttpError(404, 'Track not found.');
  const fingerprint = clientFingerprint(req);
  await sql.transaction([
    sql`UPDATE catalog_tracks SET active = false, updated_at = now() WHERE id = ${id}::uuid`,
    sql`UPDATE catalog_renditions SET active = false WHERE track_id = ${id}::uuid`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash)
        VALUES ('admin', 'admin', 'catalog.track.disabled', 'track', ${id}, ${fingerprint})`,
  ]);
  return sendJson(res, 200, { disabled: true, id });
}

async function issueAddonToken(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const body = readJsonBody(req);
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80) {
    throw new HttpError(422, 'Token name must be 1 to 80 characters.');
  }
  const name = body.name.trim();
  const rawToken = makeAddonToken();
  const tokenHash = hashToken(rawToken);
  const tokenId = randomUUID();
  const fingerprint = clientFingerprint(req);
  const details = JSON.stringify({ tokenPrefix: rawToken.slice(0, 12) });
  const sql = getDatabase();
  await sql.transaction([
    sql`INSERT INTO addon_tokens (id, name, token_hash, token_prefix)
        VALUES (${tokenId}::uuid, ${name}, ${tokenHash}, ${rawToken.slice(0, 12)})`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash, details)
        VALUES ('admin', 'admin', 'addon_token.created', 'addon_token', ${tokenId}, ${fingerprint}, ${details}::jsonb)`,
  ]);
  return sendJson(res, 201, {
    id: tokenId,
    name,
    token: rawToken,
    rootPath: addonRootPath(rawToken),
    warning: 'Copy this URL now. The full token is not stored or shown again.',
  });
}

async function listAddonTokens(): Promise<Record<string, unknown>[]> {
  const sql = getDatabase();
  return asRows(await sql`
    SELECT id, name, token_prefix, created_at, last_used_at, revoked_at
    FROM addon_tokens
    ORDER BY created_at DESC
    LIMIT 200
  `);
}

async function revokeAddonToken(req: VercelRequest, res: VercelResponse): Promise<VercelResponse> {
  assertSameOrigin(req);
  const id = queryValue(req.query.id);
  if (!isUuid(id)) throw new HttpError(400, 'Token ID is invalid.');
  const sql = getDatabase();
  const rows = asRows(await sql`SELECT id, revoked_at FROM addon_tokens WHERE id = ${id}::uuid LIMIT 1`);
  if (rows.length === 0) throw new HttpError(404, 'Token not found.');
  if (rows[0].revoked_at) throw new HttpError(409, 'Token is already revoked.');
  const fingerprint = clientFingerprint(req);
  await sql.transaction([
    sql`UPDATE addon_tokens SET revoked_at = now() WHERE id = ${id}::uuid AND revoked_at IS NULL`,
    sql`INSERT INTO security_events (actor_type, actor_id, event_type, resource_type, resource_id, client_hash)
        VALUES ('admin', 'admin', 'addon_token.revoked', 'addon_token', ${id}, ${fingerprint})`,
  ]);
  return sendJson(res, 200, { revoked: true, id });
}

const KNOWN_ACTIONS = ['overview', 'catalog', 'tokens', 'providers', 'usage', 'events'];

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<VercelResponse | void> {
  try {
    const action = actionOf(req);

    if (action === 'session') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'GET');
      return await readSession(req, res);
    }
    if (action === 'login') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      assertSameOrigin(req);
      const body = readJsonBody(req);
      if (typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 256) {
        throw new HttpError(400, 'A valid password is required.');
      }
      return await createSession(req, res, body.password);
    }
    if (action === 'logout') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      return await logout(req, res);
    }
    if (!KNOWN_ACTIONS.includes(action)) throw new HttpError(404, 'Endpoint not found.');

    if (action === 'catalog' && !['GET', 'POST', 'DELETE'].includes(req.method ?? '')) {
      return methodNotAllowed(res, 'GET, POST, DELETE');
    }
    if (action === 'tokens' && !['GET', 'POST', 'DELETE'].includes(req.method ?? '')) {
      return methodNotAllowed(res, 'GET, POST, DELETE');
    }
    if (action === 'providers' && !['GET', 'POST', 'PATCH'].includes(req.method ?? '')) {
      return methodNotAllowed(res, 'GET, POST, PATCH');
    }
    if (!['catalog', 'tokens', 'providers'].includes(action) && req.method !== 'GET') return methodNotAllowed(res, 'GET');

    await requireAdmin(req);
    if (action === 'overview') return sendJson(res, 200, { overview: await readOverview() });
    if (action === 'catalog' && req.method === 'GET') return sendJson(res, 200, { tracks: await listCatalog() });
    if (action === 'catalog' && req.method === 'POST') return await createCatalogEntry(req, res);
    if (action === 'catalog' && req.method === 'DELETE') return await disableCatalogEntry(req, res);
    if (action === 'tokens' && req.method === 'GET') return sendJson(res, 200, { tokens: await listAddonTokens() });
    if (action === 'tokens' && req.method === 'POST') return await issueAddonToken(req, res);
    if (action === 'tokens' && req.method === 'DELETE') return await revokeAddonToken(req, res);
    if (action === 'providers' && req.method === 'GET') return sendJson(res, 200, { mode: 'manual_https_catalog', providers: await listProviders() });
    if (action === 'providers' && req.method === 'POST') return await createProvider(req, res);
    if (action === 'providers' && req.method === 'PATCH') return await setProviderEnabled(req, res);
    if (action === 'usage') return sendJson(res, 200, { days: await readUsage() });
    if (action === 'events') return sendJson(res, 200, { events: await readEvents() });
    throw new HttpError(404, 'Endpoint not found.');
  } catch (error) {
    return sendApiError(res, error);
  }
}
