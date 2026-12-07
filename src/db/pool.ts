import { Pool, type PoolConfig } from 'pg';

export interface QueryResult<R = Record<string, unknown>> {
  rows: R[];
  rowCount: number | null;
}

export interface SqlExecutor {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResult<R>>;
  exec?(sql: string): Promise<void>;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export function createPgPool(connectionString: string): Pool {
  const isLocalhost =
    connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
  const sslDisabled = connectionString.includes('sslmode=disable');

  const config: PoolConfig = {
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: !isLocalhost && !sslDisabled ? { rejectUnauthorized: false } : undefined,
  };

  return new Pool(config);
}

export class PgExecutor implements SqlExecutor {
  constructor(private readonly pool: Pool) {}

  async query<R = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<R>> {
    const res = await this.pool.query(text, params);
    return { rows: res.rows as R[], rowCount: res.rowCount };
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const txExecutor: SqlExecutor = {
        query: async <R = Record<string, unknown>>(text: string, params?: unknown[]) => {
          const res = await client.query(text, params);
          return { rows: res.rows as R[], rowCount: res.rowCount };
        },
        transaction: async <U>(inner: (tx: SqlExecutor) => Promise<U>) => inner(txExecutor),
      };
      const result = await fn(txExecutor);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
