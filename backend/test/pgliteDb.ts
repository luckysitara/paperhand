import { PGlite } from '@electric-sql/pglite';
import type { Db, Queryable } from '../src/lib/db.js';
import { normParams } from '../src/lib/db.js';

const parsers = { 1700: (v: string) => v, 20: (v: string) => v };

export async function createTestDb(): Promise<Db> {
  const pg = new PGlite({ parsers });
  const run = async (exec: { query: PGlite['query']; exec: PGlite['exec'] }, sql: string, params?: unknown[]) => {
    if (!params || params.length === 0) {
      const res = await exec.exec(sql);
      return { rows: (res.at(-1)?.rows ?? []) as never[] };
    }
    const r = await exec.query(sql, normParams(params) as unknown[]);
    return { rows: r.rows as never[] };
  };
  // PGlite runs one transaction at a time; serialise tx() callers like a pool would.
  let chain: Promise<unknown> = Promise.resolve();
  return {
    query: (sql, params) => run(pg, sql, params),
    tx<T>(fn: (q: Queryable) => Promise<T>) {
      const next = chain.then(() =>
        pg.transaction(async (t) => fn({ query: (sql, params) => run(t as never, sql, params) })),
      );
      chain = next.catch(() => undefined);
      return next as Promise<T>;
    },
    close: () => pg.close(),
  };
}
