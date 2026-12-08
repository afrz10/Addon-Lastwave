import { neon } from '@neondatabase/serverless';

export class DatabaseConfigurationError extends Error {
  constructor() {
    super('Database is not configured.');
    this.name = 'DatabaseConfigurationError';
  }
}

let cachedUrl = '';
let cachedClient: ReturnType<typeof neon> | undefined;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getDatabase(): ReturnType<typeof neon> {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) throw new DatabaseConfigurationError();

  if (connectionString !== cachedUrl || !cachedClient) {
    cachedClient = neon(connectionString);
    cachedUrl = connectionString;
  }
  return cachedClient;
}

export function asRows(result: unknown): Record<string, any>[] {
  if (Array.isArray(result)) return result as Record<string, any>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) {
    return result.rows as Record<string, any>[];
  }
  return [];
}
