import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudDraftStore } from '../dist/cloud-draft-store.js';

function harness() {
  const entries = new Map(), calls = [];
  const storage = {
    getItem(key) { calls.push(['get', key]); return entries.get(key) ?? null; },
    setItem(key, value) { calls.push(['set', key]); entries.set(key, value); },
    removeItem(key) { calls.push(['remove', key]); entries.delete(key); },
  };
  return { entries, calls, storage, store: createCloudDraftStore({ getStorage: () => storage }) };
}

test('refresh recovery is isolated by account and never enumerates other accounts', () => {
  const h = harness(), a = 'account/a', b = 'account%2Fa';
  assert.equal(h.store.read(a), null);
  h.store.write(a, { latest: { documents: ['A'] } });
  h.store.write(b, { latest: { documents: ['B'] } });
  assert.equal(h.entries.size, 2, 'encoded subject keys cannot collide');
  const reloaded = createCloudDraftStore({ getStorage: () => h.storage });
  assert.deepEqual(reloaded.read(a), { latest: { documents: ['A'] } });
  assert.deepEqual(reloaded.read(b), { latest: { documents: ['B'] } });
  assert.equal(reloaded.read('account-c'), null);
  assert.equal(reloaded.remove(a), true);
  assert.equal(reloaded.remove(a), true, 'removing an absent account draft is idempotent');
  assert.deepEqual(reloaded.read(b), { latest: { documents: ['B'] } });
  assert.ok(h.calls.every(([, key]) => key.startsWith('flowline.cloud-draft.v1:')));
});

test('snapshot serialization does not retain mutable references', () => {
  const h = harness(), input = { base: { documents: [] }, latest: { documents: [{ name: '待保存' }] }, sent: null };
  assert.equal(h.store.write('owner', input), true);
  input.latest.documents[0].name = 'later';
  const first = h.store.read('owner');
  assert.equal(first.latest.documents[0].name, '待保存');
  first.latest.documents.push({ name: 'external mutation' });
  assert.equal(h.store.read('owner').latest.documents.length, 1);
  h.store.write('owner', null);
  assert.equal(h.store.read('owner'), null);
});

test('wrong owner, version or missing record fails closed and preserves the stored draft', () => {
  for (const wrong of [{ version: 1, subject: 'other', record: { private: true } }, { version: 2, subject: 'owner', record: {} }, { version: 1, subject: 'owner' }, []]) {
    const h = harness(); h.store.write('owner', {});
    const key = [...h.entries.keys()][0], raw = JSON.stringify(wrong);
    h.entries.set(key, raw);
    assert.throws(() => h.store.read('owner'), /恢复草稿格式无效/);
    assert.equal(h.entries.get(key), raw);
    assert.equal(h.calls.filter(([method]) => method === 'get').length, 1);
  }
});

test('damaged JSON is surfaced without deleting evidence', () => {
  const h = harness(); h.store.write('owner', {});
  const key = [...h.entries.keys()][0]; h.entries.set(key, '{broken');
  assert.throws(() => h.store.read('owner'), SyntaxError);
  assert.equal(h.entries.get(key), '{broken');
});

test('quota, denied storage and removal failures reach the persistence caller', () => {
  const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
  const denied = Object.assign(new Error('denied'), { name: 'SecurityError' });
  const h = harness(); h.storage.setItem = () => { throw quota; };
  assert.throws(() => h.store.write('owner', {}), error => error === quota);
  const blocked = createCloudDraftStore({ getStorage() { throw denied; } });
  for (const operation of [() => blocked.read('owner'), () => blocked.write('owner', {}), () => blocked.remove('owner')]) {
    assert.throws(operation, error => error === denied);
  }
  h.storage.removeItem = () => { throw denied; };
  assert.throws(() => h.store.remove('owner'), error => error === denied);
  assert.throws(() => createCloudDraftStore({ getStorage: () => null }).read('owner'), /不支持标签页恢复/);
});

test('invalid owners and unserializable records do not write any storage', () => {
  const h = harness();
  for (const subject of [null, undefined, '', ' ', 'owner\nother', 'a'.repeat(513)]) {
    assert.throws(() => h.store.write(subject, {}), /有效的账号标识/);
  }
  assert.throws(() => h.store.write('owner', undefined), /格式无效/);
  const circular = {}; circular.self = circular;
  assert.throws(() => h.store.write('owner', circular), TypeError);
  assert.equal(h.entries.size, 0); assert.equal(h.calls.length, 0);
});

test('default storage is evaluated lazily and uses only sessionStorage', t => {
  const oldSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const oldLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const h = harness(); let sessionReads = 0;
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { sessionReads++; return h.storage; } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('must not touch localStorage'); } });
  t.after(() => {
    if (oldSession) Object.defineProperty(globalThis, 'sessionStorage', oldSession); else delete globalThis.sessionStorage;
    if (oldLocal) Object.defineProperty(globalThis, 'localStorage', oldLocal); else delete globalThis.localStorage;
  });
  const store = createCloudDraftStore(); assert.equal(sessionReads, 0);
  store.write('owner', { latest: 'draft' });
  assert.deepEqual(store.read('owner'), { latest: 'draft' });
  store.remove('owner'); assert.equal(sessionReads, 3);
});
