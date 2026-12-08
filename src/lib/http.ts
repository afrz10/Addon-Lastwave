import { createHash } from 'node:crypto';
import type { VercelRequest, VercelResponse } from './types.js';
import { DatabaseConfigurationError } from './database.js';

export class HttpError extends Error {
  status: number;
  publicMessage: string;
  headers?: Record<string, string>;

  constructor(status: number, publicMessage: string, headers?: Record<string, string>) {
    super(publicMessage);
    this.name = 'HttpError';
    this.status = status;
    this.publicMessage = publicMessage;
    this.headers = headers;
  }
}

export function setBaseHeaders(res: VercelResponse, addon = false): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (addon) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, User-Agent');
    res.setHeader('Access-Control-Max-Age', '600');
  }
}

export function sendJson(
  res: VercelResponse,
  status: number,
  body: unknown,
  addon = false,
): VercelResponse {
  setBaseHeaders(res, addon);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.status(status).json(body);
}

export function sendApiError(
  res: VercelResponse,
  error: unknown,
  addon = false,
): VercelResponse {
  if (error instanceof HttpError) {
    for (const [key, value] of Object.entries(error.headers ?? {})) res.setHeader(key, value);
    return sendJson(res, error.status, { error: error.publicMessage }, addon);
  }
  if (error instanceof DatabaseConfigurationError) {
    return sendJson(res, 503, { error: 'Service is not configured.' }, addon);
  }
  // Intentionally do not log request URLs, tokens, SQL parameters, or raw upstream errors.
  return sendJson(res, 500, { error: 'Request failed.' }, addon);
}

export function methodNotAllowed(
  res: VercelResponse,
  allowed: string,
  addon = false,
): VercelResponse {
  res.setHeader('Allow', allowed);
  return sendJson(res, 405, { error: 'Method not allowed.' }, addon);
}

export function assertSameOrigin(req: VercelRequest): void {
  const origin = req.headers.origin;
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (typeof origin !== 'string' || typeof host !== 'string' || !host) {
    throw new HttpError(403, 'Request origin is not allowed.');
  }

  try {
    const parsedOrigin = new URL(origin);
    if (!['https:', 'http:'].includes(parsedOrigin.protocol) || parsedOrigin.host.toLowerCase() !== host.toLowerCase()) {
      throw new HttpError(403, 'Request origin is not allowed.');
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(403, 'Request origin is not allowed.');
  }
}

export function readJsonBody(req: VercelRequest, maxBytes = 16_384): Record<string, unknown> {
  const lengthHeader = req.headers['content-length'];
  const contentLength = Array.isArray(lengthHeader) ? lengthHeader[0] : lengthHeader;
  if (contentLength !== undefined) {
    const parsedLength = Number(contentLength);
    if (!Number.isFinite(parsedLength) || parsedLength < 0) throw new HttpError(400, 'Invalid request body.');
    if (parsedLength > maxBytes) throw new HttpError(413, 'Request body is too large.');
  }

  let body: unknown = req.body;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    const text = Buffer.isBuffer(body) ? body.toString('utf8') : body;
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new HttpError(413, 'Request body is too large.');
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'Invalid JSON body.');
    }
  } else if (body !== undefined) {
    try {
      if (Buffer.byteLength(JSON.stringify(body), 'utf8') > maxBytes) {
        throw new HttpError(413, 'Request body is too large.');
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'Invalid request body.');
    }
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'A JSON object is required.');
  }
  return body as Record<string, unknown>;
}

export function clientFingerprint(req: VercelRequest): string {
  const forwardedRealIp = req.headers['x-real-ip'];
  const forwardedFor = req.headers['x-forwarded-for'];
  const candidate = Array.isArray(forwardedRealIp)
    ? forwardedRealIp[0]
    : forwardedRealIp ?? (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor?.split(',')[0]);
  const ip = typeof candidate === 'string' && candidate.trim() ? candidate.trim().slice(0, 64) : 'unknown';
  return createHash('sha256').update(ip).digest('hex');
}

export function queryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
