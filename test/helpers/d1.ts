import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));
const D1_MAX_PARAMS = 100;

type Raw = InstanceType<typeof DatabaseSync>;

function norm(v: unknown): unknown {
  // Real D1 rejects undefined at bind time; mirror it so tests catch missing `?? null`.
  if (v === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function makeStmt(raw: Raw, sql: string, params: unknown[] = []): any {
  if (params.length > D1_MAX_PARAMS) {
    throw new Error(`D1 limit: ${params.length} bound parameters > ${D1_MAX_PARAMS}`);
  }
  const p = params.map(norm) as any[];
  return {
    bind: (...next: unknown[]) => makeStmt(raw, sql, next),
    all: async () => ({ results: raw.prepare(sql).all(...p).map((r) => ({ ...r })), success: true, meta: {} }),
    first: async (col?: string) => {
      const row = raw.prepare(sql).get(...p) as Record<string, unknown> | undefined;
      if (!row) return null;
      return col ? row[col] : { ...row };
    },
    run: async () => runNow(),
    /** `run`, done before returning: what `batch` uses, so nothing can interleave with a batch. */
    runNow,
  };
  function runNow() {
    const r = raw.prepare(sql).run(...p);
    return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}

export function makeD1(opts: { until?: string } = {}): D1Database {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    if (opts.until && f.slice(0, opts.until.length) > opts.until) break;
    raw.exec(readFileSync(join(MIGRATIONS, f), 'utf8'));
  }
  const db = {
    prepare: (sql: string) => makeStmt(raw, sql),
    // D1 runs a batch as one transaction that nothing else interleaves with. The statements run here
    // without an await between them, so another request's statements cannot land inside the
    // transaction (and a second BEGIN cannot fail) while two requests run at once.
    batch: async (stmts: any[]) => {
      raw.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.runNow());
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
    exec: async (sql: string) => {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return db as unknown as D1Database;
}

/** Apply one migration file to a db made with `makeD1({ until })`. */
export async function applyMigration(db: D1Database, file: string): Promise<void> {
  await db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
}
