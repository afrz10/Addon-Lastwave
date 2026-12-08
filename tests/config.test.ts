import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

describe('production configuration', () => {
  it('rewrites tokenized LastWave roots to the serverless addon handler', () => {
    const config = JSON.parse(readFileSync(resolve(root, 'vercel.json'), 'utf8'));
    expect(config.rewrites).toContainEqual({ source: '/a/:token/:path*', destination: '/api/addon?token=:token&path=:path*' });
    expect(config.functions['api/**/*.ts'].maxDuration).toBeGreaterThan(0);
  });

  it('accepts the Node 26 runtime selected by the dedicated Vercel project', () => {
    const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    expect(packageJson.engines.node).toBe('>=22 <27');
  });

  it('ships no SQLite implementation, database credentials, or fake audio corpus', () => {
    const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const migrations = readFileSync(resolve(root, 'db/migrations/001_initial.sql'), 'utf8');
    const envExample = readFileSync(resolve(root, '.env.example'), 'utf8');
    expect(packageJson.dependencies).not.toHaveProperty('sqlite3');
    expect(packageJson.dependencies).not.toHaveProperty('better-sqlite3');
    expect(migrations).not.toMatch(/sqlite/i);
    expect(envExample).not.toMatch(/postgres:\/\/[^\s]+:[^\s]+@/i);
    expect(migrations).not.toMatch(/example\.com\/.*\.(flac|mp3|m4a)/i);
  });

  it('requires a rights-confirmed source before renditions can enter the catalog', () => {
    const migrations = readFileSync(resolve(root, 'db/migrations/001_initial.sql'), 'utf8');
    const sourcesIndex = migrations.indexOf('CREATE TABLE IF NOT EXISTS catalog_sources');
    const renditionsIndex = migrations.indexOf('CREATE TABLE IF NOT EXISTS catalog_renditions');
    expect(sourcesIndex).toBeGreaterThanOrEqual(0);
    expect(sourcesIndex).toBeLessThan(renditionsIndex);
    expect(migrations).toMatch(/authorization_reference_url text NOT NULL/);
    expect(migrations).toMatch(/rights_confirmed boolean NOT NULL DEFAULT false/);
    expect(migrations).toMatch(/source_id uuid NOT NULL REFERENCES catalog_sources\(id\)/);
    expect(migrations).toMatch(/CHECK \(url ~ '\^https:\/\/'\)/);
  });
});
