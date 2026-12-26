// The connection pool of one server instance (docs/data.md#connections). Every limit is there so a
// slow database makes requests fail instead of piling up until no connection is left.

export type PoolSettings = {
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  query_timeout: number;
  statement_timeout?: number;
};

export const POOL_DEFAULTS = {
  max: 10,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  query_timeout: 15_000,
} as const;

function positive(value: string | undefined): number | undefined {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/**
 * The pool settings from the environment. `statement_timeout` is sent only when
 * `DATABASE_STATEMENT_TIMEOUT_MS` is set: it is a connection startup parameter, which a
 * transaction pooler (PgBouncer, Neon's pooled URL) refuses, failing every connection.
 */
export function poolSettings(env: Record<string, string | undefined>): PoolSettings {
  const statement = positive(env.DATABASE_STATEMENT_TIMEOUT_MS);
  return {
    max: positive(env.DATABASE_POOL_MAX) ?? POOL_DEFAULTS.max,
    connectionTimeoutMillis:
      positive(env.DATABASE_CONNECT_TIMEOUT_MS) ?? POOL_DEFAULTS.connectionTimeoutMillis,
    idleTimeoutMillis: positive(env.DATABASE_IDLE_TIMEOUT_MS) ?? POOL_DEFAULTS.idleTimeoutMillis,
    query_timeout: positive(env.DATABASE_QUERY_TIMEOUT_MS) ?? POOL_DEFAULTS.query_timeout,
    ...(statement ? { statement_timeout: statement } : {}),
  };
}
