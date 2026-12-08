import test from 'node:test';
import assert from 'node:assert/strict';
import { createPersistentDraftStore, createCloudDraftStore, createIndexedDraftBackend, packDraftRecord, unpackDraftRecord } from '../dist/cloud-draft-store.js';

const pointer = subject => `flowline.draft-writer.v3:${encodeURIComponent(subject)}`;
const clone = value => structuredClone(value);
const storage = (values = new Map()) => ({ values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) });
const fixture = (subject = 'alice', label = 'pending') => ({ version: 1, subject, revision: 1, base: { version: 1, currentId: 'doc', templates: [], documents: [{ id: 'doc', label: 'base' }] }, latest: { version: 1, currentId: 'doc', templates: [], documents: [{ id: 'doc', label }] }, sent: null, lastSavedAt: null });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('native IDB adapter acknowledges strict writes only after transaction completion, and surfaces aborts', async () => {
  const transactions = []; let openRequest;
  const db = { close() {}, transaction(name, mode, options) {
    const tx = { name, mode, options, objectStore() { return { put(value) { tx.pendingValue = value; return {}; } }; }, abort() { tx.onabort?.(); } };
    transactions.push(tx); return tx;
  } };
  const adapter = createIndexedDraftBackend({ open() { openRequest = {}; return openRequest; } });
  let completed = false; const writing = adapter.write({ id: 'fixture' }).then(() => { completed = true; });
  openRequest.result = db; openRequest.onsuccess(); await settle();
  assert.equal(transactions[0].mode, 'readwrite'); assert.equal(transactions[0].options.durability, 'strict'); assert.equal(completed, false);
  transactions[0].oncomplete(); await writing; assert.equal(completed, true);
  const aborted = adapter.write({ id: 'second' }); await settle();
  transactions[1].error = new Error('transaction aborted after request'); transactions[1].onabort();
  await assert.rejects(aborted, /transaction aborted/);
});

test('blocked IDB upgrade can be retried and a late connection from the rejected open is closed', async () => {
  const requests = []; let closed = 0;
  const adapter = createIndexedDraftBackend({ open() { const request = {}; requests.push(request); return request; } });
  const first = adapter.read('fixture'); requests[0].onblocked(); await assert.rejects(first, /旧页面/);
  requests[0].result = { close() { closed++; } }; requests[0].onsuccess(); assert.equal(closed, 1);
  const second = adapter.read('fixture'); assert.equal(requests.length, 2);
  requests[1].error = new Error('denied storage'); requests[1].onerror(); await assert.rejects(second, /denied storage/);
});

function backend() {
  const rows = new Map(), removals = []; let nextWrite, nextRead;
  return {
    rows, removals,
    async read(id) { if (nextRead) { const work = nextRead; nextRead = null; await work(); } return rows.has(id) ? clone(rows.get(id)) : null; },
    async write(row) { if (nextWrite) { const work = nextWrite; nextWrite = null; await work(row); } rows.set(row.id, clone(row)); },
    async expired(subject, before, limit) { return [...rows.values()].filter(row => row.subject === subject && row.updatedAt <= before).slice(0, limit).map(row => row.id); },
    async removeExpired(subject, id, before) { const row = rows.get(id); if (row?.subject === subject && row.coordination === 'web-lock-v1' && row.updatedAt <= before) { rows.delete(id); removals.push(id); } },
    nextWrite: work => { nextWrite = work; }, nextRead: work => { nextRead = work; }, async close() {},
  };
}
function lockManager() {
  const held = new Set();
  return { held, async request(name, options, callback) {
    assert.equal(options.ifAvailable, true);
    if (held.has(name)) return callback(null);
    held.add(name); try { return await callback({ name }); } finally { held.delete(name); }
  } };
}
function environment() {
  const db = backend(), locks = lockManager(); let next = 0, timestamp = 100 * 86400000;
  return { db, locks, advance: ms => { timestamp += ms; },
    page: (tabStorage, options = {}) => createPersistentDraftStore({ backend: db, getStorage: () => tabStorage, locks, uuid: () => `writer-${++next}`, now: () => timestamp, ...options }) };
}

test('refresh reuses the inactive slot, recovers pending edits and never multiplies large records', async () => {
  const env = environment(), tab = storage(); let page = env.page(tab);
  const draft = fixture(); await page.read('alice'); await page.write('alice', draft);
  const original = tab.getItem(pointer('alice'));
  await page.dispose();
  for (let i = 0; i < 15; i++) {
    page = env.page(tab); assert.deepEqual(await page.read('alice'), draft);
    assert.equal(tab.getItem(pointer('alice')), original); await page.dispose();
  }
  assert.equal(env.db.rows.size, 1);
});

test('duplicated live tabs fork a record and cannot overwrite or clear each other', async () => {
  const env = environment(), firstStorage = storage(), first = env.page(firstStorage);
  await first.write('alice', fixture('alice', 'first'));
  const duplicateStorage = storage(new Map(firstStorage.values)), duplicate = env.page(duplicateStorage);
  assert.deepEqual(await duplicate.read('alice'), fixture('alice', 'first'));
  assert.notEqual(firstStorage.getItem(pointer('alice')), duplicateStorage.getItem(pointer('alice')));
  await duplicate.write('alice', fixture('alice', 'second')); await first.remove('alice');
  assert.deepEqual(await duplicate.read('alice'), fixture('alice', 'second'));
  assert.equal(await first.read('alice'), null);
  await first.dispose(); await duplicate.dispose();
});

test('an interrupted copy never publishes an empty slot; a reload still finds the predecessor', async () => {
  const env = environment(), firstStorage = storage(), first = env.page(firstStorage);
  await first.write('alice', fixture());
  const duplicateStorage = storage(new Map(firstStorage.values)), before = duplicateStorage.getItem(pointer('alice'));
  const duplicate = env.page(duplicateStorage); let release, started;
  const hasStarted = new Promise(resolve => { started = resolve; });
  env.db.nextWrite(() => new Promise(resolve => { release = resolve; started(); }));
  const copying = duplicate.read('alice'); await hasStarted;
  assert.equal(duplicateStorage.getItem(pointer('alice')), before);
  const reload = env.page(storage(new Map(duplicateStorage.values)));
  assert.deepEqual(await reload.read('alice'), fixture());
  release(); await copying;
  await first.dispose(); await duplicate.dispose(); await reload.dispose();
});

test('failed writes preserve the previous pointer and legacy source instead of hiding quota failures', async () => {
  const env = environment(), tab = storage(), legacy = createCloudDraftStore({ getStorage: () => tab });
  legacy.write('alice', fixture());
  const page = env.page(tab);
  env.db.nextWrite(async () => { throw new Error('QuotaExceededError'); });
  await assert.rejects(page.read('alice'), /QuotaExceeded/);
  assert.equal(tab.getItem(pointer('alice')), null); assert.deepEqual(legacy.read('alice'), fixture());
  await assert.rejects(page.flush(), /QuotaExceeded/);
  assert.deepEqual(await page.read('alice'), fixture());
  assert.ok(tab.getItem(pointer('alice'))); assert.equal(legacy.read('alice'), null);
  await page.dispose();
});

test('each account has its own recovery pointer across alternating logins and refreshes', async () => {
  const env = environment(), tab = storage(); let page = env.page(tab);
  await page.write('alice', fixture('alice', 'A')); const a = tab.getItem(pointer('alice')); await page.dispose();
  page = env.page(tab); await page.write('bob', fixture('bob', 'B')); const b = tab.getItem(pointer('bob'));
  assert.notEqual(a, b); assert.equal(tab.getItem(pointer('alice')), a); await page.dispose();
  page = env.page(tab); assert.deepEqual(await page.read('alice'), fixture('alice', 'A')); assert.deepEqual(await page.read('bob'), fixture('bob', 'B'));
  await page.remove('bob'); assert.deepEqual(await page.read('alice'), fixture('alice', 'A')); await page.dispose();
});

test('per-account migration reads legacy global rows without stealing an unprotected writer', async () => {
  const env = environment(), tab = storage(); tab.setItem('flowline.draft-writer.v2', 'legacy-writer');
  for (const subject of ['alice', 'bob']) env.db.rows.set(`legacy-writer:${subject}`, { id: `legacy-writer:${subject}`, version: 1, subject, record: fixture(subject), updatedAt: 1 });
  let page = env.page(tab); assert.deepEqual(await page.read('alice'), fixture('alice'));
  assert.notEqual(tab.getItem(pointer('alice')), 'legacy-writer'); await page.dispose();
  page = env.page(tab); assert.deepEqual(await page.read('bob'), fixture('bob'));
  assert.deepEqual(await page.read('alice'), fixture('alice')); assert.ok(env.db.rows.has('legacy-writer:alice')); await page.dispose();
});

test('a confirmed tombstone does not resurrect a stale sessionStorage draft on reload', async () => {
  const env = environment(), tab = storage(); let page = env.page(tab);
  await page.write('alice', fixture()); await page.remove('alice'); await page.dispose();
  createCloudDraftStore({ getStorage: () => tab }).write('alice', fixture('alice', 'stale legacy'));
  page = env.page(tab); assert.equal(await page.read('alice'), null); await page.dispose();
});

test('an expired canonical slot never falls back to a leftover legacy draft', async () => {
  const env = environment(), tab = storage(); tab.setItem(pointer('alice'), 'expired-slot');
  createCloudDraftStore({ getStorage: () => tab }).write('alice', fixture('alice', 'stale legacy'));
  const page = env.page(tab); assert.equal(await page.read('alice'), null); await page.dispose();
});

test('30-day cleanup is account-scoped, skips live locks, and rechecks timestamp before deleting', async () => {
  const env = environment(), oldTab = storage(), old = env.page(oldTab);
  await old.write('alice', fixture()); const oldId = `${oldTab.getItem(pointer('alice'))}:alice`;
  const otherId = 'other-account:bob'; env.db.rows.set(otherId, { id: otherId, subject: 'bob', updatedAt: 1, coordination: 'web-lock-v1' });
  env.advance(31 * 86400000);
  const newPage = env.page(storage()); await newPage.read('alice');
  assert.ok(env.db.rows.has(oldId), 'a live tab must keep even an old pending draft');
  await old.dispose(); await newPage.dispose();
  const cleanup = env.page(storage()); await cleanup.read('alice');
  assert.equal(env.db.rows.has(oldId), false); assert.ok(env.db.rows.has(otherId));
  assert.deepEqual(env.db.removals, [oldId]); await cleanup.dispose();
});

test('browsers without Web Locks keep independent copies and never delete possibly active drafts', async () => {
  const env = environment(), tab = storage(), first = env.page(tab, { locks: null });
  await first.write('alice', fixture()); const oldId = `${tab.getItem(pointer('alice'))}:alice`;
  env.advance(60 * 86400000); await first.dispose();
  const second = env.page(tab, { locks: null }); assert.deepEqual(await second.read('alice'), fixture());
  assert.notEqual(`${tab.getItem(pointer('alice'))}:alice`, oldId); assert.ok(env.db.rows.has(oldId));
  await second.dispose();
  const modern = env.page(storage()); await modern.read('alice');
  assert.ok(env.db.rows.has(oldId), 'a locking browser cannot prove an unprotected legacy writer is inactive'); await modern.dispose();
});

test('cleanup does not delete a record renewed after the expired-key scan', async () => {
  const env = environment(), tab = storage(), old = env.page(tab);
  await old.write('alice', fixture()); const id = `${tab.getItem(pointer('alice'))}:alice`; await old.dispose();
  env.advance(31 * 86400000);
  const scan = env.db.expired;
  env.db.expired = async (...args) => { const ids = await scan(...args); if (ids.includes(id)) env.db.rows.get(id).updatedAt = Number.MAX_SAFE_INTEGER; return ids; };
  const page = env.page(storage()); await page.read('alice'); assert.ok(env.db.rows.has(id)); await page.dispose();
});

test('compact records share unchanged documents across all three snapshots and decode without aliases', () => {
  const record = fixture();
  record.base.documents = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, label: '中'.repeat(50000) }));
  record.latest = clone(record.base); record.latest.documents[0].label = 'changed';
  record.sent = { revision: 1, workspace: clone(record.latest) };
  const packed = packDraftRecord(record), restored = unpackDraftRecord(packed);
  assert.deepEqual(restored, record);
  assert.ok(JSON.stringify(packed).length < JSON.stringify(record).length * .4);
  restored.base.documents[1].label = 'local change'; assert.notEqual(restored.latest.documents[1].label, 'local change');
  packed.value.latest.documents[0] = 100000; assert.throws(() => unpackDraftRecord(packed), /格式无效/);
});

test('queued writes capture the caller snapshot and reject another account in a stored row', async () => {
  const env = environment(), tab = storage(), page = env.page(tab), record = fixture();
  const task = page.write('alice', record); record.latest.documents[0].label = 'changed after enqueue'; await task;
  assert.deepEqual(await page.read('alice'), fixture());
  const id = `${tab.getItem(pointer('alice'))}:alice`; env.db.rows.get(id).subject = 'bob';
  await assert.rejects(page.read('alice'), /格式无效/); assert.equal(env.db.rows.get(id).subject, 'bob'); await page.dispose();
});
