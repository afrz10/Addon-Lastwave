import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[a-fA-F0-9]{32,128}$/;

export function createAddonToken(): string {
  return randomBytes(TOKEN_BYTES).toString('hex');
}

export function isValidAddonToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_PATTERN.test(value) && value.length % 2 === 0;
}

export function normalizeAddonToken(value: string): string {
  return value.toLowerCase();
}

export function hashToken(value: string): string {
  return createHash('sha256').update(value.toLowerCase(), 'utf8').digest('hex');
}

export function addonRootPath(token: string): string {
  return `/a/${token}/`;
}
