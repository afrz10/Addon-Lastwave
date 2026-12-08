import type { VercelRequest, VercelResponse } from '../src/lib/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import healthHandler from '../api/health.js';
import adminHandler from '../api/admin.js';
import addonHandler from '../api/addon.js';

function mockResponse() {
  const headers: Record<string, string | number> = {};
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    headers,
    setHeader(name: string, value: string | number) { headers[name.toLowerCase()] = value; return this; },
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; },
    end() { return this; },
  };
  return response as unknown as VercelResponse & typeof response;
}

function request(method: string, query: Record<string, string> = {}, headers: Record<string, string> = {}, body?: unknown) {
  return { method, query, headers, body } as unknown as VercelRequest;
}

const savedEnv = {
  databaseUrl: process.env.DATABASE_URL,
  passwordHash: process.env.ADMIN_PASSWORD_HASH,
  deployment: process.env.VERCEL_ENV,
};

afterEach(() => {
  if (savedEnv.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedEnv.databaseUrl;
  if (savedEnv.passwordHash === undefined) delete process.env.ADMIN_PASSWORD_HASH;
  else process.env.ADMIN_PASSWORD_HASH = savedEnv.passwordHash;
  if (savedEnv.deployment === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = savedEnv.deployment;
});

describe('readiness and fail-closed behavior', () => {
  it('reports missing Neon configuration without exposing environment values', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.ADMIN_PASSWORD_HASH;
    const res = mockResponse();
    await healthHandler(request('GET'), res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      service: 'AFRUZ AUDIO',
      status: 'degraded',
      checks: { database: 'not_configured', migrations: 'unknown', authentication: 'not_configured' },
    });
    expect(JSON.stringify(res.body)).not.toContain('postgres://');
  });

  it('does not pretend an admin session exists when setup is missing', async () => {
    delete process.env.DATABASE_URL;
    delete process.env.ADMIN_PASSWORD_HASH;
    const res = mockResponse();
    await adminHandler(request('GET', { action: 'session' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ authenticated: false, configured: false });
  });

  it('rejects an invalid addon token before requiring a database', async () => {
    delete process.env.DATABASE_URL;
    const res = mockResponse();
    await addonHandler(request('GET', { token: 'not-a-valid-token', path: 'manifest.json' }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Not found.' });
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('returns unavailable rather than successful placeholder data for a valid-shaped token with no database', async () => {
    delete process.env.DATABASE_URL;
    const res = mockResponse();
    await addonHandler(request('GET', { token: 'a'.repeat(64), path: 'manifest.json' }), res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ error: 'Service is not configured.' });
  });

  it('answers LastWave preflight without a database', async () => {
    const res = mockResponse();
    await addonHandler(request('OPTIONS'), res);
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['access-control-allow-methods']).toBe('GET, OPTIONS');
  });

  it('rejects cross-origin admin login attempts before checking credentials', async () => {
    delete process.env.DATABASE_URL;
    const res = mockResponse();
    await adminHandler(request('POST', { action: 'login' }, { origin: 'https://attacker.example', host: 'afruz-audio.vercel.app' }, { password: 'long-enough-password' }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({ error: 'Request origin is not allowed.' });
  });
});
