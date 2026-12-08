import { describe, expect, it } from 'vitest';
import { createAddonToken, addonRootPath, hashToken, isValidAddonToken } from '../src/lib/tokens.js';
import { hashPassword, isValidPasswordHash, verifyPassword } from '../src/lib/password.js';
import { parseCatalogInput, parseCatalogSourceInput, normalizeQuality, validateHttpsMediaUrl } from '../src/lib/validation.js';
import { LASTWAVE_MANIFEST, parseAddonRoute, toLastWaveSearchTrack, toLastWaveStream } from '../src/lib/lastwave.js';

const validCatalogInput = {
  title: 'A Clear Morning',
  artist: 'Example Ensemble',
  album: 'Quiet Hours',
  duration: 212,
  rightsConfirmed: true,
  rendition: {
    sourceId: '16b627cc-ea1e-41c2-9dd8-01c9405c99a2',
    quality: 'hi_res',
    url: 'https://media.example.org/audio/clear-morning.flac',
    format: 'flac',
    codec: 'flac',
    container: 'flac',
    sampleRate: 96_000,
    bitDepth: 24,
    bitrate: null,
  },
};

describe('private addon tokens', () => {
  it('creates a 256-bit hex token and a LastWave-compatible private root', () => {
    const token = createAddonToken();
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(isValidAddonToken(token)).toBe(true);
    expect(addonRootPath(token)).toBe(`/a/${token}/`);
    expect(hashToken(token)).toHaveLength(64);
    expect(hashToken(token)).not.toBe(token);
  });

  it('rejects short or malformed credentials before database work', () => {
    expect(isValidAddonToken('deadbeef')).toBe(false);
    expect(isValidAddonToken('z'.repeat(64))).toBe(false);
    expect(isValidAddonToken('../'.repeat(22))).toBe(false);
  });
});

describe('administrator password hashing', () => {
  it('uses a salted scrypt hash and verifies only the right password', async () => {
    const hash = await hashPassword('A long, unguessable test passphrase!');
    expect(isValidPasswordHash(hash)).toBe(true);
    expect(hash).not.toContain('A long');
    expect(await verifyPassword('A long, unguessable test passphrase!', hash)).toBe(true);
    expect(await verifyPassword('incorrect passphrase', hash)).toBe(false);
    expect(await hashPassword('A long, unguessable test passphrase!')).not.toBe(hash);
  });

  it('rejects weak password input and malformed stored hashes', async () => {
    await expect(hashPassword('short')).rejects.toThrow(/12 to 256/);
    expect(isValidPasswordHash('password')).toBe(false);
    expect(await verifyPassword('password', 'not-a-hash')).toBe(false);
  });
});

describe('catalog and media validation', () => {
  it('normalizes LastWave quality aliases without inventing a tier', () => {
    expect(normalizeQuality('hi-res')).toBe('hi_res');
    expect(normalizeQuality('hires')).toBe('hi_res');
    expect(normalizeQuality('max')).toBe('hi_res');
    expect(normalizeQuality('flac')).toBe('lossless');
    expect(normalizeQuality('atmos')).toBe('atmos');
    expect(normalizeQuality('unknown')).toBeNull();
  });

  it('accepts an accurate HTTPS Hi-Res rendition with a rights confirmation', () => {
    const entry = parseCatalogInput(validCatalogInput);
    expect(entry.rightsConfirmed).toBe(true);
    expect(entry.rendition.sampleRate).toBe(96_000);
    expect(entry.rendition.bitDepth).toBe(24);
    expect(entry.rendition.url).toBe('https://media.example.org/audio/clear-morning.flac');
  });

  it('refuses non-HTTPS, embedded-credential, local, private, and fragment URLs', () => {
    for (const url of [
      'http://media.example.org/song.flac',
      'https://user:password@media.example.org/song.flac',
      'https://localhost/song.flac',
      'https://192.168.1.5/song.flac',
      'https://media.example.org/song.flac#fragment',
    ]) {
      expect(() => validateHttpsMediaUrl(url)).toThrow();
    }
  });

  it('will not publish a catalog item without an explicit rights confirmation', () => {
    expect(() => parseCatalogInput({ ...validCatalogInput, rightsConfirmed: false })).toThrow(/right to serve/);
  });

  it('registers only explicit, HTTPS permission references and requires a source ID for renditions', () => {
    expect(parseCatalogSourceInput({
      name: 'Licensed Archive',
      authorizationReferenceUrl: 'https://provider.example/terms',
      rightsConfirmed: true,
    })).toEqual({
      name: 'Licensed Archive',
      authorizationReferenceUrl: 'https://provider.example/terms',
      rightsConfirmed: true,
    });
    expect(() => parseCatalogSourceInput({
      name: 'Unverified Archive',
      authorizationReferenceUrl: 'https://provider.example/terms',
      rightsConfirmed: false,
    })).toThrow(/permits the intended use/);
    expect(() => parseCatalogSourceInput({
      name: 'Insecure Archive',
      authorizationReferenceUrl: 'http://provider.example/terms',
      rightsConfirmed: true,
    })).toThrow(/public HTTPS/);
    expect(() => parseCatalogInput({
      ...validCatalogInput,
      rendition: { ...validCatalogInput.rendition, sourceId: 'not-a-source' },
    })).toThrow(/registered source/);
  });

  it('rejects false Hi-Res claims and an invalid Atmos profile', () => {
    const falseHiRes = { ...validCatalogInput, rendition: { ...validCatalogInput.rendition, bitDepth: 16 } };
    expect(() => parseCatalogInput(falseHiRes)).toThrow(/Hi-Res metadata/);
    const falseAtmos = {
      ...validCatalogInput,
      rendition: {
        ...validCatalogInput.rendition,
        quality: 'atmos',
        format: 'dash',
        codec: 'aac',
        container: 'mp4',
        sampleRate: 44_100,
        bitDepth: null,
      },
    };
    expect(() => parseCatalogInput(falseAtmos)).toThrow(/Atmos metadata/);
  });
});

describe('LastWave protocol serialization', () => {
  it('advertises the required stable identity and both resources', () => {
    expect(LASTWAVE_MANIFEST).toEqual({ id: 'com.afruz.audio.addon', name: 'AFRUZ AUDIO', version: '0.1.0', resources: ['search', 'stream'] });
  });

  it('maps real track metadata and never marks stereo content as Atmos', () => {
    const track = toLastWaveSearchTrack({
      id: '16b627cc-ea1e-41c2-9dd8-01c9405c99a2', title: 'A Clear Morning', artist: 'Example Ensemble', album: 'Quiet Hours',
      duration: 212, format: 'flac', quality: 'hi_res',
    });
    expect(track).toMatchObject({ title: 'A Clear Morning', duration: 212, format: 'flac', audioQuality: 'HI_RES_LOSSLESS', atmos: false });
    expect(track).not.toHaveProperty('bitDepth');
  });

  it('returns accurate stream metadata and omits bit depth for lossy sources', () => {
    const stream = toLastWaveStream({
      url: 'https://media.example.org/audio/track.m4a', format: 'm4a', codec: 'mp4a.40.2', container: 'mp4',
      sample_rate: 44_100, bit_depth: null, bitrate: 320_000, quality: 'high', audio_mode: null,
    });
    expect(stream).toMatchObject({ url: 'https://media.example.org/audio/track.m4a', sampleRate: 44_100, bitrate: 320_000, encrypted: false });
    expect(stream).not.toHaveProperty('bitDepth');
  });

  it('parses only the expected addon resources', () => {
    expect(parseAddonRoute('manifest.json')).toEqual({ type: 'manifest' });
    expect(parseAddonRoute('/search/')).toEqual({ type: 'search' });
    expect(parseAddonRoute('stream/16b627cc-ea1e-41c2-9dd8-01c9405c99a2')).toEqual({ type: 'stream', id: '16b627cc-ea1e-41c2-9dd8-01c9405c99a2' });
    expect(parseAddonRoute('../manifest.json')).toBeNull();
    expect(parseAddonRoute('stream/not-a-uuid')).toBeNull();
  });
});
