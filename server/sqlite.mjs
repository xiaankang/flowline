import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { constants, closeSync, mkdirSync, openSync, chmodSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultMigrations = fileURLToPath(new URL('../drizzle/', import.meta.url));

/** Persistent SQLite with the atomic batch contract used by the application APIs. */
export function openDatabase(filename, { migrationsDir = defaultMigrations } = {}) {
  if (typeof filename !== 'string' || !filename) throw new TypeError('A database filename is required');
  if (filename !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(filename)), { recursive: true, mode: 0o700 });
    const descriptor = openSync(filename, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
    closeSync(descriptor);
    chmodSync(filename, 0o600);
  }
  const sqlite = new DatabaseSync(filename);
  try {
    sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    const migrations = readdirSync(migrationsDir).filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name)).sort().map(name => {
      const sql = readFileSync(path.join(migrationsDir, name), 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
    sqlite.exec('CREATE TABLE IF NOT EXISTS flowline_schema_migrations (name TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL)');
    const applied = sqlite.prepare('SELECT name,checksum FROM flowline_schema_migrations ORDER BY name').all();
    for (const row of applied) {
      const source = migrations.find(migration => migration.name === row.name);
      if (!source || source.checksum !== row.checksum) throw new Error(`Applied migration has changed or is missing: ${row.name}`);
    }
    for (const migration of migrations) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        // Recheck under the write lock, including when two processes start together.
        const existing = sqlite.prepare('SELECT checksum FROM flowline_schema_migrations WHERE name=?').get(migration.name);
        if (existing && existing.checksum !== migration.checksum) throw new Error(`Applied migration has changed: ${migration.name}`);
        if (!existing) {
          sqlite.exec(migration.sql);
          sqlite.prepare('INSERT INTO flowline_schema_migrations(name,checksum,applied_at) VALUES(?,?,?)').run(migration.name, migration.checksum, Date.now());
        }
        sqlite.exec('COMMIT');
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    }
  } catch (error) { sqlite.close(); throw error; }

  let queue = Promise.resolve(), closing = false, closeTask;
  const statementOwner = Symbol('database statement');
  const execute = ({ sql, values }) => {
    const bindings = values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    const native = sqlite.prepare(sql);
    const results = native.columns().length ? native.all(...bindings).map(row => ({ ...row })) : (native.run(...bindings), []);
    return { success: true, results, meta: { changes: Number(sqlite.prepare('SELECT changes() AS changes').get().changes) } };
  };
  function batch(statements) {
    if (closing) return Promise.reject(new Error('Database is closing'));
    if (!Array.isArray(statements) || statements.some(statement => !statement?.[statementOwner])) return Promise.reject(new TypeError('Invalid database batch'));
    const task = queue.then(() => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(execute);
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    });
    queue = task.catch(() => {});
    return task;
  }
  function prepare(sql, values = []) {
    if (typeof sql !== 'string') throw new TypeError('SQL must be a string');
    const statement = { [statementOwner]: true, sql, values, bind: (...bindings) => prepare(sql, bindings), run: () => batch([statement]).then(results => results[0]) };
    return statement;
  }
  return {
    sqlite, prepare, batch,
    close() {
      if (!closeTask) { closing = true; closeTask = queue.then(() => sqlite.close()); }
      return closeTask;
    },
  };
}
