import { isIP } from 'node:net';
import { HttpError } from './http.js';

export type Quality = 'hi_res' | 'lossless' | 'high' | 'atmos';

export type RenditionInput = {
  sourceId: string;
  quality: Quality;
  url: string;
  format: 'flac' | 'mp3' | 'aac' | 'm4a' | 'wav' | 'alac' | 'opus' | 'dash';
  codec: string;
  container: string;
  sampleRate: number;
  bitDepth: number | null;
  bitrate: number | null;
  atmos: boolean;
  audioMode: string | null;
};

export type CatalogInput = {
  title: string;
  artist: string;
  album: string | null;
  duration: number;
  rightsConfirmed: true;
  rendition: RenditionInput;
};

export type CatalogSourceInput = {
  name: string;
  authorizationReferenceUrl: string;
  rightsConfirmed: true;
};

const FORMATS = new Set(['flac', 'mp3', 'aac', 'm4a', 'wav', 'alac', 'opus', 'dash']);
const QUALITIES = new Set<Quality>(['hi_res', 'lossless', 'high', 'atmos']);

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, field: string, max: number, required = true): string | null {
  if (value === null || value === undefined || value === '') {
    if (required) throw new HttpError(422, `${field} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw new HttpError(422, `${field} is invalid.`);
  const text = value.trim();
  if (!text && required) throw new HttpError(422, `${field} is required.`);
  if (text.length > max) throw new HttpError(422, `${field} is too long.`);
  return text || null;
}

function boundedInteger(value: unknown, field: string, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new HttpError(422, `${field} is invalid.`);
  }
  return number;
}

function nullableInteger(value: unknown, field: string, allowed: number[], max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = boundedInteger(value, field, 1, max);
  if (!allowed.includes(parsed)) throw new HttpError(422, `${field} is invalid.`);
  return parsed;
}

function isPrivateIpv4(host: string): boolean {
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = octets;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127);
}

function isPrivateIpv6(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
  const mapped = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return mapped ? isPrivateIpv4(mapped[1]) : false;
}

export function validateHttpsMediaUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new HttpError(422, 'Media URL is invalid.');
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new HttpError(422, 'Media URL is invalid.');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash || !hostname ||
      hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new HttpError(422, 'Media URL must be a public HTTPS URL without credentials or fragments.');
  }
  const ipVersion = isIP(hostname);
  if ((ipVersion === 4 && isPrivateIpv4(hostname)) || (ipVersion === 6 && isPrivateIpv6(hostname))) {
    throw new HttpError(422, 'Media URL must not target a private or local address.');
  }
  return parsed.toString();
}

export function normalizeQuality(value: unknown): Quality | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/[-\s]/g, '_');
  if (normalized === 'hires' || normalized === 'max') return 'hi_res';
  if (normalized === 'flac') return 'lossless';
  return QUALITIES.has(normalized as Quality) ? normalized as Quality : null;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function parseCatalogSourceInput(value: unknown): CatalogSourceInput {
  if (!plainObject(value)) throw new HttpError(400, 'A JSON object is required.');
  const name = boundedText(value.name, 'Source name', 100) as string;
  if (value.rightsConfirmed !== true) throw new HttpError(422, 'Confirm that this source permits the intended use.');
  let authorizationReferenceUrl: string;
  try {
    authorizationReferenceUrl = validateHttpsMediaUrl(value.authorizationReferenceUrl);
  } catch {
    throw new HttpError(422, 'Permission reference must be a public HTTPS URL.');
  }
  return { name, authorizationReferenceUrl, rightsConfirmed: true };
}

export function parseCatalogInput(value: unknown): CatalogInput {
  if (!plainObject(value)) throw new HttpError(400, 'A JSON object is required.');
  const title = boundedText(value.title, 'Title', 240) as string;
  const artist = boundedText(value.artist, 'Artist', 240) as string;
  const album = boundedText(value.album, 'Album', 240, false);
  const duration = boundedInteger(value.duration, 'Duration', 1, 86_400);
  if (value.rightsConfirmed !== true) throw new HttpError(422, 'Confirm that you have the right to serve this recording.');
  if (!plainObject(value.rendition)) throw new HttpError(422, 'A rendition is required.');

  const input = value.rendition;
  if (!isUuid(input.sourceId)) throw new HttpError(422, 'Choose a registered source.');
  const sourceId = input.sourceId;
  const quality = normalizeQuality(input.quality);
  if (!quality) throw new HttpError(422, 'Quality tier is invalid.');
  const url = validateHttpsMediaUrl(input.url);
  const format = boundedText(input.format, 'Format', 16) as string;
  if (!FORMATS.has(format)) throw new HttpError(422, 'Format is not supported.');
  const codec = boundedText(input.codec, 'Codec', 32) as string;
  const container = boundedText(input.container, 'Container', 20) as string;
  if (!/^[A-Za-z0-9._+-]+$/.test(codec) || !/^[A-Za-z0-9._+-]+$/.test(container)) {
    throw new HttpError(422, 'Codec or container is invalid.');
  }
  const sampleRate = boundedInteger(input.sampleRate, 'Sample rate', 8_000, 384_000);
  const bitDepth = nullableInteger(input.bitDepth, 'Bit depth', [8, 16, 24, 32], 32);
  const bitrate = input.bitrate === null || input.bitrate === undefined || input.bitrate === ''
    ? null
    : boundedInteger(input.bitrate, 'Bitrate', 8_000, 20_000_000);

  let audioMode: string | null = null;
  if (quality === 'atmos') {
    if (format !== 'dash' || codec !== 'eac3-joc' || container !== 'mp4' || sampleRate !== 48_000 || bitDepth !== null) {
      throw new HttpError(422, 'Atmos metadata must describe a 48 kHz E-AC-3 JOC DASH stream.');
    }
    audioMode = 'DOLBY_ATMOS';
  } else if (quality === 'hi_res') {
    if (bitDepth !== 24 || sampleRate < 44_100 || !['flac', 'alac', 'wav', 'dash'].includes(format)) {
      throw new HttpError(422, 'Hi-Res metadata must describe a lossless 24-bit rendition.');
    }
  } else if (quality === 'lossless') {
    if (bitDepth !== 16 || sampleRate !== 44_100 || !['flac', 'alac', 'wav', 'dash'].includes(format)) {
      throw new HttpError(422, 'Lossless metadata must describe 16-bit, 44.1 kHz audio.');
    }
  } else if (bitDepth !== null || !['mp3', 'aac', 'm4a', 'opus', 'dash'].includes(format)) {
    throw new HttpError(422, 'High-tier metadata must describe a lossy rendition without a bit-depth claim.');
  }

  return {
    title,
    artist,
    album,
    duration,
    rightsConfirmed: true,
    rendition: {
      sourceId,
      quality,
      url,
      format: format as RenditionInput['format'],
      codec,
      container,
      sampleRate,
      bitDepth,
      bitrate,
      atmos: quality === 'atmos',
      audioMode,
    },
  };
}
