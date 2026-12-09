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
    // A new connection costs several round trips (TCP, TLS, auth), which is slow when
    // the database is a long way off. Keep idle ones for just under the 5 minutes after
    // which Neon suspends an idle compute, so a page load right after another reuses one.
    idleTimeoutMillis: 240_000,
    keepAlive: true,
    connectionTimeoutMillis: 10_000,
    ssl: !isLocalhost && !sslDisabled ? { rejectUnauthorized: false } : undefined,
  };

  const pool = new Pool(config);
  // Without a listener, an error on an idle connection (Neon suspending the compute, a
  // network blip) is an unhandled 'error' event and takes the whole process down. The
  // pool discards the broken client and opens a fresh one on the next query.
  pool.on('error', (error) => {
    console.warn('[db] idle connection error (discarded):', error.message);
  });
  return pool;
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
