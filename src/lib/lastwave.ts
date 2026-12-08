import type { Quality } from './validation.js';

export const LASTWAVE_MANIFEST = {
  id: 'com.afruz.audio.addon',
  name: 'AFRUZ AUDIO',
  version: '0.1.0',
  resources: ['search', 'stream'],
} as const;

const SEARCH_QUALITY: Record<Quality, string> = {
  hi_res: 'HI_RES_LOSSLESS',
  lossless: 'LOSSLESS',
  high: 'HIGH',
  atmos: 'DOLBY_ATMOS',
};

const STREAM_QUALITY: Record<Quality, string> = {
  hi_res: 'Hi-Res Lossless',
  lossless: 'Lossless',
  high: 'High',
  atmos: 'Dolby Atmos',
};

export type SearchTrackRecord = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  duration: number;
  format: string;
  quality: Quality;
};

export type StreamRecord = {
  url: string;
  format: string;
  codec: string;
  container: string;
  sample_rate: number;
  bit_depth: number | null;
  bitrate: number | null;
  quality: Quality;
  audio_mode: string | null;
};

export function toLastWaveSearchTrack(record: SearchTrackRecord): Record<string, unknown> {
  const atmos = record.quality === 'atmos';
  return {
    id: record.id,
    title: record.title,
    artist: record.artist,
    ...(record.album ? { album: record.album } : {}),
    duration: Number(record.duration),
    format: record.format,
    audioQuality: SEARCH_QUALITY[record.quality],
    atmos,
    ...(atmos ? { audioModes: ['DOLBY_ATMOS'] } : {}),
  };
}

export function toLastWaveStream(record: StreamRecord): Record<string, unknown> {
  const atmos = record.quality === 'atmos';
  const dash = record.format === 'dash';
  return {
    url: record.url,
    format: record.format,
    ...(dash ? { manifest: 'dash' } : {}),
    codec: record.codec,
    container: record.container,
    sampleRate: Number(record.sample_rate),
    ...(record.bit_depth === null ? {} : { bitDepth: Number(record.bit_depth) }),
    ...(record.bitrate === null ? {} : { bitrate: Number(record.bitrate) }),
    quality: STREAM_QUALITY[record.quality],
    ...(atmos ? { audioMode: 'DOLBY_ATMOS' } : {}),
    encrypted: false,
  };
}

export function parseAddonRoute(route: unknown): { type: 'manifest' } | { type: 'search' } | { type: 'stream'; id: string } | null {
  if (typeof route !== 'string') return null;
  const cleaned = route.replace(/^\/+|\/+$/g, '');
  if (cleaned === 'manifest.json') return { type: 'manifest' };
  if (cleaned === 'search') return { type: 'search' };
  const match = cleaned.match(/^stream\/([0-9a-f-]{36})$/i);
  if (match) return { type: 'stream', id: match[1] };
  return null;
}
