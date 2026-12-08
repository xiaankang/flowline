import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
const migration = ['0000_ai_limits', '0001_accounts', '0002_collab', '0007_collab_history'].map(name => readFileSync(new URL(`../../drizzle/${name}.sql`, import.meta.url), 'utf8')).join('\n');

/** Execute the production D1 SQL in real SQLite, with D1's atomic batch contract. */
export function sqliteD1(filename = ':memory:', { initialize = true } = {}) {
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA busy_timeout = 5000;');
  if (initialize) sqlite.exec(migration);
  let queue = Promise.resolve();
  const state = { failBatchAt: null, failRelease: false, afterBatch: null };
  function execute({ sql, values }) {
    // D1 accepts ArrayBuffer BLOB bindings; node:sqlite accepts Uint8Array.
    values = values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value);
    if (state.failRelease && sql.startsWith('UPDATE ai_request_leases')) throw new Error('SYNTHETIC_PRIVATE_DATABASE_FAILURE');
    const statement = sqlite.prepare(sql), columns = statement.columns();
    const results = columns.length ? statement.all(...values).map(row => ({ ...row })) : (statement.run(...values), []);
    const changes = Number(sqlite.prepare('SELECT changes() AS changes').get().changes);
    return { success: true, results, meta: { changes } };
  }
  function prepare(sql) {
    const statement = { sql, values: [], bind(...values) { return { ...statement, values, run: async () => execute({ sql, values }) }; }, run: async () => execute(statement) };
    return statement;
  }
  return {
    sqlite, state, prepare,
    batch(statements) {
      const task = queue.then(() => {
        sqlite.exec('BEGIN IMMEDIATE');
        let results;
        try {
          results = statements.map((statement, index) => {
            if (state.failBatchAt === index) throw new Error('SYNTHETIC_PRIVATE_DATABASE_FAILURE');
            return execute(statement);
          });
          sqlite.exec('COMMIT');
        } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
        return state.afterBatch ? Promise.resolve(state.afterBatch()).then(() => results) : results;
      });
      queue = task.catch(() => {}); return task;
    },
    close() { sqlite.close(); },
  };
}
