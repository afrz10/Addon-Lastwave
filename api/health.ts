import type { VercelRequest, VercelResponse } from '../src/lib/types.js';
import { asRows, getDatabase, isDatabaseConfigured } from '../src/lib/database.js';
import { sendJson } from '../src/lib/http.js';
import { isValidPasswordHash } from '../src/lib/password.js';

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<VercelResponse | void> {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const authentication = isValidPasswordHash(process.env.ADMIN_PASSWORD_HASH) ? 'configured' : 'not_configured';
  const deployment = process.env.VERCEL === '1' ? 'deployed' : 'local';
  const environment = process.env.VERCEL_ENV ?? 'local';
  if (!isDatabaseConfigured()) {
    return sendJson(res, 503, {
      service: 'AFRUZ AUDIO',
      deployment,
      environment,
      status: 'degraded',
      checks: { database: 'not_configured', migrations: 'unknown', authentication },
    });
  }

  try {
    const sql = getDatabase();
    const rows = asRows(await sql`
      SELECT
        to_regclass('public.schema_migrations') IS NOT NULL AS migrations,
        to_regclass('public.admin_sessions') IS NOT NULL AS sessions,
        to_regclass('public.addon_tokens') IS NOT NULL AS addon_tokens,
        to_regclass('public.catalog_tracks') IS NOT NULL AS catalog_tracks,
        to_regclass('public.catalog_sources') IS NOT NULL AS catalog_sources,
        to_regclass('public.catalog_renditions') IS NOT NULL AS catalog_renditions,
        to_regclass('public.security_events') IS NOT NULL AS security_events,
        to_regclass('public.rate_limit_buckets') IS NOT NULL AS rate_limits,
        to_regclass('public.daily_usage') IS NOT NULL AS usage
    `);
    const schema = rows[0] ?? {};
    const migrationsReady = Boolean(schema.migrations && schema.sessions && schema.addon_tokens &&
      schema.catalog_tracks && schema.catalog_sources && schema.catalog_renditions && schema.security_events && schema.rate_limits && schema.usage);
    const ready = migrationsReady && authentication === 'configured';
    return sendJson(res, ready ? 200 : 503, {
      service: 'AFRUZ AUDIO',
      deployment,
      environment,
      status: ready ? 'ready' : 'degraded',
      checks: {
        database: 'connected',
        migrations: migrationsReady ? 'ready' : 'pending',
        authentication,
      },
    });
  } catch {
    return sendJson(res, 503, {
      service: 'AFRUZ AUDIO',
      deployment,
      environment,
      status: 'degraded',
      checks: { database: 'unavailable', migrations: 'unknown', authentication },
    });
  }
}
